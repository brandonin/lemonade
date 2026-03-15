#include "lemon/backends/fishspeech_server.h"
#include "lemon/backends/backend_utils.h"
#include "lemon/backend_manager.h"
#include "lemon/system_info.h"
#include "lemon/utils/process_manager.h"
#include "lemon/utils/json_utils.h"
#include "lemon/error_types.h"
#include <httplib.h>
#include <iostream>
#include <vector>
#include <lemon/utils/aixlog.hpp>

#ifdef _WIN32
#include <windows.h>
#else
#include <sys/stat.h>
#include <unistd.h>
#endif

using namespace lemon::utils;

namespace lemon {
namespace backends {

#ifndef LEMONADE_TRAY
InstallParams FishSpeechServer::get_install_params(const std::string& backend, const std::string& version) {
    InstallParams params;
    params.repo = "lemonade-sdk/fish-speech";

    if (backend == "nvidia_dgpu") {
#ifdef _WIN32
        params.filename = "fish-speech-windows-nvidia-x86_64.tar.gz";
#elif defined(__linux__)
        params.filename = "fish-speech-linux-nvidia-x86_64.tar.gz";
#else
        throw std::runtime_error("NVIDIA fish-speech only supported on Windows and Linux");
#endif
    } else if (backend == "metal") {
#ifdef __APPLE__
        params.filename = "fish-speech-macos-arm64.tar.gz";
#else
        throw std::runtime_error("Metal fish-speech only supported on macOS");
#endif
    } else {
#ifdef _WIN32
        params.filename = "fish-speech-windows-x86_64.tar.gz";
#elif defined(__linux__)
        params.filename = "fish-speech-linux-x86_64.tar.gz";
#elif defined(__APPLE__)
        params.filename = "fish-speech-macos-arm64.tar.gz";
#else
        throw std::runtime_error("Unsupported platform for fish-speech");
#endif
    }

    return params;
}
#endif

FishSpeechServer::FishSpeechServer(const std::string& log_level, ModelManager* model_manager, BackendManager* backend_manager)
    : WrappedServer("fish-speech-server", log_level, model_manager, backend_manager) {

}

FishSpeechServer::~FishSpeechServer() {
    unload();
}

void FishSpeechServer::load(const std::string& model_name, const ModelInfo& model_info, const RecipeOptions& options, bool do_not_upgrade) {
    LOG(INFO, "FishSpeechServer") << "Loading model: " << model_name << std::endl;

    // Detect best backend (prefer GPU/Metal)
    std::string backend = "cpu";
    auto supported = SystemInfo::get_supported_backends(SPEC.recipe);
    for (const auto& b : supported.backends) {
        if (b == "nvidia_dgpu" || b == "metal") {
            backend = b;
            break;
        }
    }

    LOG(INFO, "FishSpeechServer") << "Using backend: " << backend << std::endl;

    // Install fish-speech if needed
    backend_manager_->install_backend(SPEC.recipe, backend);

    std::string exe_path = BackendUtils::get_backend_binary_path(SPEC, backend);
    if (exe_path.empty()) {
        throw std::runtime_error("Could not find fish-speech binary for backend: " + backend);
    }

    // Resolve model path
    fs::path model_path = fs::path(model_info.resolved_path());
    if (model_path.empty() || !fs::exists(model_path)) {
        throw std::runtime_error("Model directory not found for checkpoint: " + model_info.checkpoint());
    }

    // Choose a port
    port_ = choose_port();
    if (port_ == 0) {
        throw std::runtime_error("Failed to find an available port");
    }

    LOG(INFO, "FishSpeechServer") << "Starting server on port " << port_ << std::endl;

    std::vector<std::pair<std::string, std::string>> env_vars;
    fs::path exe_dir = fs::path(exe_path).parent_path();
#ifndef _WIN32
    std::string lib_path = exe_dir.string();
    const char* existing_ld_path = std::getenv("LD_LIBRARY_PATH");
    if (existing_ld_path && strlen(existing_ld_path) > 0) {
        lib_path = lib_path + ":" + std::string(existing_ld_path);
    }
    env_vars.push_back({"LD_LIBRARY_PATH", lib_path});
    LOG(INFO, "FishSpeechServer") << "Setting LD_LIBRARY_PATH=" << lib_path << std::endl;
#endif

    // Build command line arguments
    std::vector<std::string> args = {
        "--model", model_path.string(),
        "--device", (backend == "cpu" ? "cpu" : (backend == "metal" ? "mps" : "cuda")),
        "--host", "127.0.0.1",
        "--port", std::to_string(port_)
    };

    // Launch the subprocess
    process_handle_ = utils::ProcessManager::start_process(
        exe_path,
        args,
        "",
        is_debug(),
        false,
        env_vars
    );

    if (process_handle_.pid == 0) {
        throw std::runtime_error("Failed to start fish-speech process");
    }

    LOG(INFO, "FishSpeechServer") << "Process started with PID: " << process_handle_.pid << std::endl;

    // Wait for server to be ready
    if (!wait_for_ready("/v1/health")) {
        unload();
        throw std::runtime_error("fish-speech failed to start or become ready");
    }
}

void FishSpeechServer::unload() {
    if (process_handle_.pid != 0) {
        LOG(INFO, "FishSpeechServer") << "Stopping server (PID: " << process_handle_.pid << ")" << std::endl;
        utils::ProcessManager::stop_process(process_handle_);
        port_ = 0;
        process_handle_ = {nullptr, 0};
    }
}

json FishSpeechServer::chat_completion(const json& request) {
    return json{
        {"error", {
            {"message", "Fish-Speech does not support text completion. Use audio speech endpoints instead."},
            {"type", "unsupported_operation"},
            {"code", "model_not_applicable"}
        }}
    };
}

json FishSpeechServer::completion(const json& request) {
    return json{
        {"error", {
            {"message", "Fish-Speech does not support text completion. Use audio speech endpoints instead."},
            {"type", "unsupported_operation"},
            {"code", "model_not_applicable"}
        }}
    };
}

json FishSpeechServer::responses(const json& request) {
    return json{
        {"error", {
            {"message", "Fish-Speech does not support text completion. Use audio speech endpoints instead."},
            {"type", "unsupported_operation"},
            {"code", "model_not_applicable"}
        }}
    };
}

void FishSpeechServer::audio_speech(const json& request, httplib::DataSink& sink) {
    json tts_request = request;
    forward_streaming_request("/v1/audio/speech", tts_request.dump(), sink, false);
}

} // namespace backends
} // namespace lemon
