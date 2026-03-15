import React, { useState, useRef, useCallback } from "react";
import { AppSettings, ClonedVoice, TTSSettingKey } from "../utils/appSettings";
import { ModelsData } from "../utils/modelData";

interface TTSSettingsProps {
  settings: AppSettings;
  modelsData: ModelsData;
  onValueChangeFunc: (key: TTSSettingKey | "clonedVoices", value: string | boolean | ClonedVoice[]) => void;
  onResetFunc: (key: TTSSettingKey) => void;
}

export const voiceOptions: string[] = [
  "",
  "ash",
  "ballad",
  "coral",
  "echo",
  "fable",
  "nova",
  "onyx",
  "sage",
  "shimmer",
  "verse",
  "marin",
  "cedar",
  "alloy",
];

/**
 * Well-known reference passage for deep voice cloning.
 * The "Stella" / Harvard sentences — widely used for speech quality
 * evaluation and voice cloning because they cover a broad phoneme range
 * in natural, conversational English.
 */
const DEEP_CLONE_PROMPT =
  "Please call Stella. Ask her to bring these things with her from the store: " +
  "six spoons of fresh snow peas, five thick slabs of blue cheese, and maybe " +
  "a snack for her brother Bob. We also need a small plastic snake and a big " +
  "toy frog for the kids. She can scoop these things into three red bags, and " +
  "we will go meet her Wednesday at the train station.";

/** Build a WAV file (data-URL) from raw PCM-16 chunks at the given sample rate. */
function buildWavDataUrl(chunks: Int16Array[], sampleRate: number): string {
  const totalSamples = chunks.reduce((sum, c) => sum + c.length, 0);
  const dataBytes = totalSamples * 2;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);

  const writeString = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeString(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  writeString(8, "WAVE");
  writeString(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeString(36, "data");
  view.setUint32(40, dataBytes, true);

  let offset = 44;
  for (const chunk of chunks) {
    for (let i = 0; i < chunk.length; i++) {
      view.setInt16(offset, chunk[i], true);
      offset += 2;
    }
  }

  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return `data:audio/wav;base64,${btoa(binary)}`;
}

const TTSSettings: React.FC<TTSSettingsProps> = ({ settings, modelsData, onValueChangeFunc, onResetFunc }) => {
  const [newVoiceName, setNewVoiceName] = useState("");
  const [newVoiceText, setNewVoiceText] = useState("");
  const [newVoiceAudio, setNewVoiceAudio] = useState("");

  // Microphone recording state
  const [isRecording, setIsRecording] = useState(false);
  const [recordingDuration, setRecordingDuration] = useState(0);
  const [micError, setMicError] = useState<string | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const sourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Int16Array[]>([]);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  /** Derive available TTS models from modelsData. */
  const ttsModels = Object.entries(modelsData)
    .filter(([, info]) => {
      const labels = info.labels ?? [];
      return labels.includes("tts") || labels.includes("speech");
    })
    .map(([id]) => id)
    .sort();

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (event) => {
      const base64 = event.target?.result as string;
      setNewVoiceAudio(base64);
    };
    reader.readAsDataURL(file);
  };

  const handleAddClonedVoice = () => {
    if (!newVoiceName || !newVoiceAudio) return;

    const newVoice: ClonedVoice = {
      id: `clone-${Date.now()}`,
      name: newVoiceName,
      referenceAudio: newVoiceAudio,
      referenceText: newVoiceText,
    };

    const updatedVoices = [...(settings.tts.clonedVoices || []), newVoice];
    onValueChangeFunc("clonedVoices", updatedVoices);

    setNewVoiceName("");
    setNewVoiceText("");
    setNewVoiceAudio("");
  };

  const handleRemoveClonedVoice = (id: string) => {
    const updatedVoices = settings.tts.clonedVoices.filter((v) => v.id !== id);
    onValueChangeFunc("clonedVoices", updatedVoices);
  };

  /** Insert the deep-clone reference prompt into the Reference Text field. */
  const handleUseDeepClonePrompt = () => {
    setNewVoiceText(DEEP_CLONE_PROMPT);
  };

  // --- Microphone recording ---

  const startRecording = useCallback(async () => {
    try {
      setMicError(null);
      chunksRef.current = [];
      setRecordingDuration(0);

      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
      });
      streamRef.current = stream;

      const audioContext = new AudioContext();
      audioContextRef.current = audioContext;
      const nativeRate = audioContext.sampleRate;

      const source = audioContext.createMediaStreamSource(stream);
      sourceRef.current = source;

      const processor = audioContext.createScriptProcessor(4096, 1, 1);
      processorRef.current = processor;

      const TARGET_RATE = 16000;

      processor.onaudioprocess = (e) => {
        const inputData = e.inputBuffer.getChannelData(0);
        const ratio = nativeRate / TARGET_RATE;
        const outputLength = Math.floor(inputData.length / ratio);
        const int16 = new Int16Array(outputLength);

        for (let i = 0; i < outputLength; i++) {
          const srcIdx = i * ratio;
          const floor = Math.floor(srcIdx);
          const ceil = Math.min(floor + 1, inputData.length - 1);
          const frac = srcIdx - floor;
          const sample = inputData[floor] * (1 - frac) + inputData[ceil] * frac;
          const s = Math.max(-1, Math.min(1, sample));
          int16[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
        }

        chunksRef.current.push(int16);
      };

      source.connect(processor);
      const muteNode = audioContext.createGain();
      muteNode.gain.value = 0;
      processor.connect(muteNode);
      muteNode.connect(audioContext.destination);

      timerRef.current = setInterval(() => {
        setRecordingDuration((prev) => prev + 1);
      }, 1000);

      setIsRecording(true);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to access microphone";
      setMicError(msg);
      console.error("Mic recording error:", err);
    }
  }, []);

  const stopRecording = useCallback(() => {
    if (processorRef.current) {
      processorRef.current.disconnect();
      processorRef.current.onaudioprocess = null;
      processorRef.current = null;
    }
    if (sourceRef.current) {
      sourceRef.current.disconnect();
      sourceRef.current = null;
    }
    if (audioContextRef.current) {
      audioContextRef.current.close().catch(console.error);
      audioContextRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }

    if (chunksRef.current.length > 0) {
      const wavDataUrl = buildWavDataUrl(chunksRef.current, 16000);
      setNewVoiceAudio(wavDataUrl);
    }

    setIsRecording(false);
  }, []);

  const formatDuration = (seconds: number): string => {
    const m = Math.floor(seconds / 60);
    const s = seconds % 60;
    return `${m}:${s.toString().padStart(2, "0")}`;
  };

  const allVoiceOptions = [
    ...voiceOptions,
    ...(settings.tts.clonedVoices || []).map((v) => v.id),
  ];

  const getVoiceLabel = (voice: string) => {
    if (voice === "") return "Select a voice...";
    const clone = settings.tts.clonedVoices?.find((v) => v.id === voice);
    return clone ? `Clone: ${clone.name}` : voice;
  };

  return (
    <div className="settings-section-container">
      {/* TTS Model Selector (dropdown) */}
      <div className={`settings-section ${settings.tts.model.useDefault ? "settings-section-default" : ""}`}>
        <div className="settings-label-row">
          <label className="settings-label">
            <span className="settings-label-text">TTS Model</span>
            <span className="settings-description">Select the model used for text-to-speech conversion.</span>
          </label>
          <button type="button" className="settings-field-reset" onClick={() => onResetFunc("model")} disabled={settings.tts.model.useDefault}>
            Reset
          </button>
        </div>
        <select
          className="form-input form-select"
          value={settings.tts.model.value}
          onChange={(e) => onValueChangeFunc("model", e.target.value)}
        >
          {ttsModels.length === 0 && (
            <option value={settings.tts.model.value}>{settings.tts.model.value}</option>
          )}
          {ttsModels.map((modelId) => (
            <option key={modelId} value={modelId}>{modelId}</option>
          ))}
        </select>
      </div>

      {/* User Voice */}
      <div className={`settings-section ${settings.tts.userVoice.useDefault ? "settings-section-default" : ""}`}>
        <div className="settings-label-row">
          <label className="settings-label">
            <span className="settings-label-text">User Voice</span>
            <span className="settings-description">Use the selected voice for TTS conversion of user messages.</span>
          </label>
          <button type="button" className="settings-field-reset" onClick={() => onResetFunc("userVoice")} disabled={settings.tts.userVoice.useDefault}>
            Reset
          </button>
        </div>
        <select className="form-input form-select" value={settings.tts.userVoice.value} onChange={(e) => onValueChangeFunc("userVoice", e.target.value)}>
          {allVoiceOptions.map((voice: string, index: number) => {
            const label = getVoiceLabel(voice);
            return <option key={index} value={voice} disabled={voice === ""}>{label}</option>;
          })}
        </select>
      </div>

      {/* Assistant Voice */}
      <div className={`settings-section ${settings.tts.assistantVoice.useDefault ? "settings-section-default" : ""}`}>
        <div className="settings-label-row">
          <label className="settings-label">
            <span className="settings-label-text">Assistant Voice</span>
            <span className="settings-description">Use the selected voice for TTS conversion of assistant messages.</span>
          </label>
          <button type="button" className="settings-field-reset" onClick={() => onResetFunc("assistantVoice")} disabled={settings.tts.assistantVoice.useDefault}>
            Reset
          </button>
        </div>
        <select className="form-input form-select" value={settings.tts.assistantVoice.value} onChange={(e) => onValueChangeFunc("assistantVoice", e.target.value)}>
          {allVoiceOptions.map((voice: string, index: number) => {
            const label = getVoiceLabel(voice);
            return <option key={index} value={voice} disabled={voice === ""}>{label}</option>;
          })}
        </select>
      </div>

      {/* Enable TTS */}
      <div className={`settings-section ${settings.tts.enableTTS.useDefault ? "settings-section-default" : ""}`}>
        <div className="settings-label-row">
          <span className="settings-label-text">Enable TTS</span>
          <button type="button" className="settings-field-reset" onClick={() => onResetFunc("enableTTS")} disabled={settings.tts.enableTTS.useDefault}>
            Reset
          </button>
        </div>
        <label className="settings-checkbox-label">
          <input
            type="checkbox"
            checked={settings.tts.enableTTS.value}
            onChange={(e) => onValueChangeFunc("enableTTS", e.target.checked)}
            className="settings-checkbox"
          />
          <div className="settings-checkbox-content">
            <span className="settings-description">Enables TTS conversion for all messages.</span>
          </div>
        </label>
      </div>

      {/* Enable User TTS */}
      <div className={`settings-section ${settings.tts.enableUserTTS.useDefault ? "settings-section-default" : ""}`}>
        <div className="settings-label-row">
          <span className="settings-label-text">Enable User TTS</span>
          <button type="button" className="settings-field-reset" onClick={() => onResetFunc("enableUserTTS")} disabled={settings.tts.enableUserTTS.useDefault}>
            Reset
          </button>
        </div>
        <label className="settings-checkbox-label">
          <input
            type="checkbox"
            checked={settings.tts.enableUserTTS.value}
            onChange={(e) => onValueChangeFunc("enableUserTTS", e.target.checked)}
            className="settings-checkbox"
          />
          <div className="settings-checkbox-content">
            <span className="settings-description">Enables TTS conversion for user messages.</span>
          </div>
        </label>
      </div>

      {/* Voice Cloning */}
      <div className="settings-section">
        <div className="settings-label-row">
          <span className="settings-label-text">Voice Cloning (Fish Speech)</span>
          <span className="settings-description">
            Create voice clones by uploading or recording reference audio. For best results, use
            15-30 seconds of clear speech with the transcript below.
          </span>
        </div>

        <div style={{ marginTop: "10px" }}>
          <input
            type="text"
            placeholder="Voice Name"
            value={newVoiceName}
            onChange={(e) => setNewVoiceName(e.target.value)}
            className="settings-text-input"
            style={{ marginBottom: "5px" }}
          />

          <div style={{ marginBottom: "5px", position: "relative" }}>
            <textarea
              placeholder="Reference Text (Transcript of the audio)"
              value={newVoiceText}
              onChange={(e) => setNewVoiceText(e.target.value)}
              className="settings-text-input"
              style={{ height: "80px", resize: "vertical", paddingBottom: "28px" }}
            />
            <button
              type="button"
              className="settings-field-reset"
              onClick={handleUseDeepClonePrompt}
              style={{ position: "absolute", bottom: "6px", right: "6px", fontSize: "11px" }}
              title="Insert the Stella passage — a standard prompt that covers a broad phoneme range, ideal for deep voice cloning."
            >
              Use Deep Clone Prompt
            </button>
          </div>

          {/* Audio source: file upload or microphone */}
          <div style={{ display: "flex", gap: "8px", alignItems: "center", marginBottom: "10px", flexWrap: "wrap" }}>
            <input
              type="file"
              accept="audio/*"
              onChange={handleFileUpload}
              disabled={isRecording}
              style={{ flex: "1 1 auto", minWidth: 0 }}
            />
            <span style={{ color: "var(--text-tertiary)", fontSize: "12px" }}>or</span>
            {isRecording ? (
              <button
                type="button"
                className="form-button"
                onClick={stopRecording}
                style={{ background: "#c0392b", color: "#fff", minWidth: "140px" }}
              >
                Stop Recording ({formatDuration(recordingDuration)})
              </button>
            ) : (
              <button
                type="button"
                className="form-button"
                onClick={startRecording}
                style={{ minWidth: "140px" }}
              >
                Record from Mic
              </button>
            )}
          </div>

          {micError && (
            <div style={{ color: "#ff4444", fontSize: "12px", marginBottom: "8px" }}>{micError}</div>
          )}

          {newVoiceAudio && !isRecording && (
            <div style={{ marginBottom: "10px" }}>
              <span className="settings-description">Preview reference audio:</span>
              <audio controls src={newVoiceAudio} style={{ display: "block", marginTop: "4px", width: "100%" }} />
            </div>
          )}

          <button
            type="button"
            className="form-button"
            onClick={handleAddClonedVoice}
            disabled={!newVoiceName || !newVoiceAudio}
          >
            Add Cloned Voice
          </button>
        </div>

        {/* Emotion / Style tag */}
        <div style={{ marginTop: "20px" }}>
          <span className="settings-label-text">Emotion / Style Tag</span>
          <span className="settings-description">Add natural language tags for emotion (e.g., [whisper], [excited]).</span>
          <input
            type="text"
            placeholder="e.g. [whisper]"
            value={settings.tts.emotionTag?.value || ""}
            onChange={(e) => onValueChangeFunc("emotionTag", e.target.value)}
            className="settings-text-input"
            style={{ marginTop: "5px" }}
          />
        </div>

        {/* Saved clones list */}
        {settings.tts.clonedVoices?.length > 0 && (
          <div style={{ marginTop: "20px" }}>
            <span className="settings-description">Saved Clones:</span>
            <ul style={{ listStyle: "none", padding: 0, marginTop: "5px" }}>
              {settings.tts.clonedVoices.map((voice) => (
                <li
                  key={voice.id}
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    marginBottom: "5px",
                    padding: "5px",
                    background: "rgba(255,255,255,0.05)",
                    borderRadius: "4px",
                  }}
                >
                  <span>{voice.name}</span>
                  <button
                    type="button"
                    className="settings-field-reset"
                    onClick={() => handleRemoveClonedVoice(voice.id)}
                    style={{ color: "#ff4444" }}
                  >
                    Delete
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
};

export default TTSSettings;
