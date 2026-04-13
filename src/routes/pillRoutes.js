const express = require('express');
const multer = require('multer');
const sharp = require('sharp');
const { analyzePill } = require('../services/visionService');
const { lookupDrug } = require('../services/fdaService');

const router = express.Router();

const ALLOWED_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

const DISCLAIMER =
  'This result is for reference only. Always confirm with a pharmacist or prescriber.';

function fileFilter(_req, file, cb) {
  if (ALLOWED_MIME_TYPES.has(file.mimetype)) {
    cb(null, true);
  } else {
    cb(Object.assign(new Error('Invalid file type. Please upload a JPG, PNG, or WEBP image.'), { status: 400 }));
  }
}

const upload = multer({
  storage: multer.memoryStorage(),
  fileFilter,
});

const uploadFields = upload.fields([
  { name: 'image_front', maxCount: 1 },
  { name: 'image_back', maxCount: 1 },
]);

function handleUpload(req, res, next) {
  uploadFields(req, res, (err) => {
    if (!err) return next();
    if (err.status === 400) {
      return res.status(400).json({ error: err.message });
    }
    next(err);
  });
}

async function resizeImage(buffer) {
  return sharp(buffer)
    .resize(1500, 1500, { fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 85 })
    .toBuffer();
}

router.post('/', handleUpload, async (req, res) => {
  console.log('[identify] Request received —', new Date().toISOString());
  try {
    const front = req.files?.image_front?.[0];
    if (!front) {
      return res.status(400).json({ error: 'No front image provided.' });
    }

    const back = req.files?.image_back?.[0] ?? null;
    console.log(`[identify] Images received — front: ${front.size} bytes${back ? `, back: ${back.size} bytes` : ''}`);

    const [frontBuffer, backBuffer] = await Promise.all([
      resizeImage(front.buffer),
      back ? resizeImage(back.buffer) : Promise.resolve(null),
    ]);

    console.log(`[identify] Images resized — front: ${frontBuffer.length} bytes${backBuffer ? `, back: ${backBuffer.length} bytes` : ''}`);

    const pillData = await analyzePill(
      frontBuffer,
      'image/jpeg',
      backBuffer
    );

    console.log('[identify] Vision response:', JSON.stringify(pillData, null, 2));

    // Unidentifiable pill — no imprint and no drug name
    if (!pillData.imprint && !pillData.drug_name) {
      console.log('[identify] No imprint or drug name — returning unknown');
      return res.json({
        drug_name: 'Unknown',
        dosage: 'Unknown',
        imprint: null,
        shape: pillData.shape || null,
        color: pillData.color || null,
        confidence: 'low',
        warning: 'Could not identify this pill. Try a clearer photo with better lighting.',
        disclaimer: DISCLAIMER,
      });
    }

    const fdaResult = await lookupDrug(
      pillData.imprint,
      pillData.shape,
      pillData.color,
      pillData.drug_name,
      pillData.estimated_dosage
    );

    console.log('[identify] FDA lookup response:', JSON.stringify(fdaResult, null, 2));

    const response = {
      drug_name: fdaResult?.brand_name || pillData.drug_name || 'Unknown',
      dosage: fdaResult?.active_ingredients || pillData.estimated_dosage || 'Unknown',
      imprint: pillData.imprint ?? null,
      shape: pillData.shape,
      color: pillData.color,
      confidence: pillData.confidence,
      disclaimer: DISCLAIMER,
    };

    if (pillData.confidence === 'low') {
      response.warning = 'Low confidence match. Please verify with a pharmacist.';
    }

    console.log('[identify] Sending response:', JSON.stringify(response, null, 2));
    return res.json(response);
  } catch (err) {
    const detail = err.response?.data || err.message;
    console.error('[identify] ERROR:', err.stack || err.message);
    console.error('[identify] ERROR detail:', JSON.stringify(detail, null, 2));
    return res.status(500).json({ error: 'Failed to identify pill.', detail });
  }
});

module.exports = router;
