const axios = require('axios');
const sharp = require('sharp');

const SYSTEM_PROMPT = `You are a pharmaceutical identification assistant. You may receive one or two images of a pill or tablet. If two images are provided, the first is the front and the second is the back. Combine imprint text from both sides into a single imprint string separated by a slash, e.g. 'M/30'.

Extract the following information and respond ONLY in valid JSON with no extra text, markdown, or code fences:
{
  "imprint": string (any text, numbers, or symbols stamped on the pill from all sides combined, or null if none),
  "shape": string (round, oval, capsule, rectangle, etc.),
  "color": string (primary color of the pill),
  "drug_name": string (the generic drug name you believe this is based on the imprint, shape, and color, or null if unknown),
  "estimated_dosage": string (the most likely strength/dosage based on the imprint, e.g. "100 mg", or null if unknown),
  "confidence": string (high, medium, or low)
}`;

async function resizeToBase64(buffer) {
  const resized = await sharp(buffer)
    .resize({ width: 1024, height: 1024, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 85 })
    .toBuffer();
  return resized.toString('base64');
}

async function analyzePill(frontBuffer, frontMimeType, backBuffer = null) {
  const frontB64 = await resizeToBase64(frontBuffer);

  const imageContent = [
    {
      type: 'image',
      source: { type: 'base64', media_type: 'image/jpeg', data: frontB64 },
    },
  ];

  if (backBuffer) {
    const backB64 = await resizeToBase64(backBuffer);
    imageContent.push({
      type: 'image',
      source: { type: 'base64', media_type: 'image/jpeg', data: backB64 },
    });
  }

  imageContent.push({
    type: 'text',
    text: backBuffer
      ? 'Identify this pill. The first image is the front, the second is the back.'
      : 'Identify this pill.',
  });

  const response = await axios.post(
    'https://api.anthropic.com/v1/messages',
    {
      model: 'claude-opus-4-6',
      max_tokens: 500,
      system: SYSTEM_PROMPT,
      messages: [{ role: 'user', content: imageContent }],
    },
    {
      headers: {
        'x-api-key': process.env.ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01',
        'Content-Type': 'application/json',
      },
    }
  );

  const raw = response.data.content[0].text.trim();
  const text = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  return JSON.parse(text);
}

module.exports = { analyzePill };
