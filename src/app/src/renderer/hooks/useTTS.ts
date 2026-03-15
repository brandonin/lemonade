import { useState, useEffect } from "react";
import { LOADING, PAUSED, PLAYING } from "../AudioButton";
import { AppSettings } from "../utils/appSettings";
import { serverFetch } from "../utils/serverConfig";
import { ensureModelReady, DownloadAbortError } from "../utils/backendInstaller";
import { ModelsData } from "../utils/modelData";
import { MessageContent } from "../utils/chatTypes";

/**
 * @param activeModel - The resolved TTS model to use for all synthesis. When
 *   provided, this takes priority over `appSettings.tts.model.value`.
 */
export function useTTS(
  appSettings: AppSettings | null,
  modelsData: ModelsData,
  activeModel?: string,
) {
  const [currentVoice, setVoice] = useState("");
  const [audioState, setAudioState] = useState<number>(0);
  const [pressedAudioButton, setPressedAudioButton] = useState<number>(-1);
  const [currentAudio, setCurrentAudio] = useState<HTMLAudioElement | null>(null);

  /** The TTS model used by every code-path in this hook. */
  const resolvedModel = activeModel ?? appSettings?.tts.model.value;

  useEffect(() => {
    if (appSettings) {
      setVoice(appSettings.tts.userVoice.value);
    }
  }, [appSettings]);

  useEffect(() => {
    if (currentAudio) {
      currentAudio.addEventListener("ended", stopAudio);
      currentAudio.addEventListener("error", stopAudio);
      currentAudio.play().catch(() => console.error("Playback prevented"));
    }
    return () => {
      currentAudio?.removeEventListener("ended", stopAudio);
      currentAudio?.removeEventListener("error", stopAudio);
    };
  }, [currentAudio, audioState]);

  const playAudio = (audioUrl: string) => {
    setCurrentAudio(new Audio(audioUrl));
    setAudioState(PLAYING);
  };

  const stopAudio = () => {
    if (currentAudio) {
      currentAudio.pause();
      if (currentAudio.src.startsWith("blob:")) {
        URL.revokeObjectURL(currentAudio.src);
      }
      setCurrentAudio(null);
    }
    setPressedAudioButton(-1);
    setAudioState(PAUSED);
  };

  interface TTSRequestBody {
    model: string | undefined;
    input: string;
    voice: string;
    emotion_tag: string;
    reference_audio?: string;
    reference_text?: string;
  }

  /** Core TTS API call (no pre-flight). */
  const doTextToSpeech = async (message: MessageContent, ttsVoice: string) => {
    setAudioState(LOADING);

    let textMessage: string;
    if (Array.isArray(message)) {
      textMessage = message.map((item) => (item.type === "text" ? item.text : "")).join(",");
    } else {
      textMessage = message;
    }

    const emotionTag = appSettings?.tts.emotionTag?.value ?? "";
    const clonedVoices = appSettings?.tts.clonedVoices ?? [];
    const clonedVoice = clonedVoices.find((v) => v.id === ttsVoice);

    const requestBody: TTSRequestBody = {
      model: resolvedModel,
      input: textMessage,
      voice: clonedVoice ? "clone" : ttsVoice,
      emotion_tag: emotionTag,
    };

    if (clonedVoice) {
      requestBody.reference_audio = clonedVoice.referenceAudio;
      requestBody.reference_text = clonedVoice.referenceText;
    }

    const response = await serverFetch("/audio/speech", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(requestBody),
    });

    if (!response.ok) {
      throw new Error(`HTTP error! status: ${response.status}`);
    }

    const respBlob = await response.blob();
    const audioUrl = URL.createObjectURL(respBlob);
    playAudio(audioUrl);
    setAudioState(PLAYING);
  };

  /**
   * TTS with its own pre-flight (for inline audio buttons, independent of
   * the panel state machine).
   */
  const handleTextToSpeech = async (message: MessageContent, ttsVoice: string) => {
    if (resolvedModel) {
      try {
        await ensureModelReady(resolvedModel, modelsData);
      } catch (error: unknown) {
        if (error instanceof DownloadAbortError) return;
        console.error("TTS pre-flight failed:", error);
        stopAudio();
        return;
      }
    }

    try {
      await doTextToSpeech(message, ttsVoice);
    } catch (err: unknown) {
      console.error("TTS error:", err);
      stopAudio();
    }
  };

  const handleAudioButtonClick = async (message: MessageContent, btnIndex: number, role?: string) => {
    const prevButton = pressedAudioButton;
    let voice = currentVoice;

    stopAudio();

    if (prevButton === btnIndex) {
      return;
    }

    if (role && appSettings) {
      voice = role === "assistant"
        ? appSettings.tts.assistantVoice.value
        : appSettings.tts.userVoice.value;
    }

    setPressedAudioButton(btnIndex);
    await handleTextToSpeech(message, voice);
  };

  return {
    currentVoice,
    setVoice,
    audioState,
    pressedAudioButton,
    currentAudio,
    playAudio,
    stopAudio,
    doTextToSpeech,
    handleTextToSpeech,
    handleAudioButtonClick,
  };
}
