"""
Fish-Speech TTS tests for Lemonade Server.
Tests one-shot voice cloning.
"""

import base64
import requests
import unittest

from utils.server_base import (
    ServerTestBase,
    run_server_tests,
)
from utils.test_models import (
    TIMEOUT_MODEL_OPERATION,
    TIMEOUT_DEFAULT,
)

FISH_SPEECH_MODEL = "fish-speech-1.5"

class FishSpeechTests(ServerTestBase):
    """Tests for Fish-Speech TTS and One-Shot Cloning."""

    def test_001_one_shot_cloning(self):
        """Test one-shot voice cloning with Fish-Speech."""
        # Dummy base64 audio (minimal WAV header)
        dummy_audio = base64.b64encode(b"RIFF\x24\x00\x00\x00WAVEfmt \x10\x00\x00\x00\x01\x00\x01\x00\x44\xac\x00\x00\x88\x58\x01\x00\x02\x00\x10\x00data\x00\x00\x00\x00").decode('utf-8')
        
        payload = {
            "model": FISH_SPEECH_MODEL,
            "input": "This is a one-shot cloned voice test.",
            "voice": "clone",
            "reference_audio": dummy_audio,
            "reference_text": "Reference transcript.",
            "response_format": "mp3"
        }

        print(f"[INFO] Sending one-shot cloning request with model {FISH_SPEECH_MODEL}")

        response = requests.post(
            f"{self.base_url}/audio/speech",
            json=payload,
            timeout=TIMEOUT_MODEL_OPERATION,
        )

        self.assertEqual(
            response.status_code,
            200,
            f"One-shot cloning failed with status {response.status_code}: {response.text}",
        )

        # Basic check for audio response
        self.assertTrue(
            len(response.content) > 0,
            "Response should contain audio data",
        )

        print(f"[OK] One-shot cloning request successful")

if __name__ == "__main__":
    # Note: To run this, you need the fish-speech-1.5 model loaded/available.
    # This is a template for manual or automated integration testing.
    run_server_tests(FishSpeechTests, "FISH-SPEECH TESTS")
