/**
 * Real Embeddings
 *
 * OpenAI text-embedding-3-small integration for semantic search.
 * Falls back gracefully when OPENAI_API_KEY is not set.
 */

/**
 * Get embedding vector for text using OpenAI API.
 * Returns null if API key is not available.
 */
export async function getEmbedding(text: string): Promise<number[] | null> {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) return null;

  try {
    const response = await fetch('https://api.openai.com/v1/embeddings', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: 'text-embedding-3-small',
        input: text.slice(0, 8191), // Model limit
      }),
    });

    if (!response.ok) return null;
    const data = (await response.json()) as { data: { embedding: number[] }[] };
    return data.data[0]?.embedding || null;
  } catch {
    return null;
  }
}

/**
 * Compute cosine similarity between two vectors.
 */
export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length) return 0;

  let dotProduct = 0;
  let normA = 0;
  let normB = 0;

  for (let i = 0; i < a.length; i++) {
    dotProduct += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }

  const denominator = Math.sqrt(normA) * Math.sqrt(normB);
  return denominator === 0 ? 0 : dotProduct / denominator;
}
