/**
 * Voice Transcription
 *
 * Transcribes audio files using OpenAI Whisper API.
 * Used by channel adapters to convert voice messages to text
 * before forwarding to the agent container.
 */

import fs from 'fs';

const OPENAI_API_KEY = process.env.OPENAI_API_KEY || '';

export async function transcribeAudio(
  filePath: string,
): Promise<string | null> {
  if (!OPENAI_API_KEY) {
    console.warn('Voice transcription unavailable: OPENAI_API_KEY not set');
    return null;
  }

  try {
    const file = fs.readFileSync(filePath);
    const filename = filePath.split('/').pop() || 'audio.ogg';

    const formData = new FormData();
    formData.append('file', new Blob([file]), filename);
    formData.append('model', 'whisper-1');

    const response = await fetch(
      'https://api.openai.com/v1/audio/transcriptions',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${OPENAI_API_KEY}`,
        },
        body: formData,
      },
    );

    if (!response.ok) {
      const err = await response.text();
      console.error(`Whisper API error: ${response.status} ${err}`);
      return null;
    }

    const result = (await response.json()) as { text: string };
    return result.text;
  } catch (err) {
    console.error('Transcription failed:', err);
    return null;
  }
}
