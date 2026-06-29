'use strict';

const express = require('express');
const browserManager = require('./browserManager');
const { renderXmlToSvg, BpmnRenderError } = require('./render');
const { jsonModelToXml } = require('./pipeline');

//jpeg convertor
const sharp = require('sharp');

const app = express();

// Generous limit — BPMN JSON models with many elements can get large.
app.use(express.json({ limit: '10mb' }));

const PORT = Number(process.env.PORT || 4000);

/**
 * POST /convert
 * body: JSON BPMN model (same shape your frontend currently parses with
 *       JSON.parse(jsonText) before calling jsonToBpmnXml)
 * returns: 200, Content-Type: image/svg+xml, raw SVG markup
 *
 * On failure, returns JSON: { error: string }
 */
app.post('/convert', async (req, res) => {
  const parsed = req.body;
  const format = (req.query.format || 'svg').toLowerCase();

  if (!['svg', 'jpeg', 'jpg'].includes(format)) {
    return res.status(400).json({
      error: 'format must be one of: svg, jpeg'
    });
  }

  if (!parsed || typeof parsed !== 'object') {
    return res.status(400).json({
      error: 'Request body must be a JSON object.'
    });
  }

  try {
    const finalXml = await jsonModelToXml(parsed);
    const { svg, warnings } = await renderXmlToSvg(finalXml);

    if (warnings.length) {
      console.warn('[render] warnings:', warnings);
    }

    if (format === 'svg') {
      res.type('image/svg+xml');
      return res.send(svg);
    }

    const jpegBuffer = await sharp(Buffer.from(svg))
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: 100 })
      .toBuffer();

    res.type('image/jpeg');
    return res.send(jpegBuffer);

  } catch (err) {
    console.error(err);

    const status = err instanceof BpmnRenderError ? 422 : 500;

    return res.status(status).json({
      error: err.message
    });
  }
});
app.get('/health', (req, res) => {
  res.json({ ok: true, browserConnected: Boolean(browserManager.browser) });
});

let server;

async function start() {
  // Warm the browser up at boot, not on the first request, so the first
  // real conversion isn't slow.
  await browserManager.launch();

  server = app.listen(PORT, () => {
    console.log(`bpmn-svg-service listening on :${PORT}`);
  });
}

async function shutdown(signal) {
  console.log(`Received ${signal}, shutting down...`);
  if (server) await new Promise((resolve) => server.close(resolve));
  await browserManager.close();
  process.exit(0);
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

start().catch((err) => {
  console.error('Failed to start service:', err);
  process.exit(1);
});

module.exports = app;
