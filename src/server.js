'use strict';

const express = require('express');
const browserManager = require('./browserManager');
const { BpmnRenderError } = require('./render');
const { validateJson, createXmlFromJson, createSvgFromJson, ValidationError } = require('./pipeline');
const { DOMParser } = require('@xmldom/xmldom');

const { extractSelectedElements } = require('../utils');

const app = express();

// Generous limit — BPMN JSON models with many elements can get large.
app.use(express.json({ limit: '10mb' }));

const PORT = Number(process.env.PORT || 4000);
const HOST = process.env.HOST || '127.0.0.1';

/**
 * Shared error responder. Logs the full error to the console and sends a
 * JSON body that always includes err.message, so failures are visible both
 * server-side and to the client — instead of a generic "Internal server
 * error." string that hides what actually went wrong.
 */
function handleError(res, err) {
  console.error(err);

  if (err instanceof ValidationError) {
    return res.status(400).json({ error: err.message, errors: err.errors });
  }

  const status = err instanceof BpmnRenderError ? 422 : 500;
  return res.status(status).json({ error: err.message || 'Internal server error.' });
}

function requireJsonBody(req, res) {
  const parsed = req.body;
  if (!parsed || typeof parsed !== 'object') {
    res.status(400).json({ error: 'Request body must be a JSON object.' });
    return null;
  }
  return parsed;
}

/**
 * POST /validate
 * body: JSON BPMN model
 * returns: 200 { valid: true } on success, or 400 { valid: false, errors }
 * on failure — never throws for validation failures, since "invalid" is
 * an expected, well-formed response here, not a server error.
 *
 * Only calls validateJson — no XML generation, no browser/Puppeteer
 * involvement at all, so this stays cheap even for a large model.
 */
app.post('/validate', (req, res) => {
  const parsed = requireJsonBody(req, res);
  if (!parsed) return;

  try {
    validateJson(parsed);
    return res.json({ valid: true });
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(400).json({ valid: false, errors: err.errors });
    }
    return handleError(res, err);
  }
});

/**
 * POST /convert
 * body: JSON BPMN model (same shape your frontend currently parses with
 *       JSON.parse(jsonText) before calling jsonToBpmnXml)
 * returns: 200, Content-Type: image/svg+xml or image/jpeg, raw image bytes
 *
 * On failure, returns JSON: { error: string, errors?: object[] }
 */
app.post('/convert', async (req, res) => {
  const parsed = requireJsonBody(req, res);
  if (!parsed) return;

  const format = (req.query.format || 'svg').toLowerCase();
  if (!['svg', 'jpeg', 'jpg'].includes(format)) {
    return res.status(400).json({ error: 'format must be one of: svg, jpeg' });
  }

  try {
    const { buffer, contentType, warnings } = await createSvgFromJson(parsed, { format });

    if (warnings.length) {
      console.warn('[render] warnings:', warnings);
    }

    res.type(contentType);
    return res.send(buffer);
  } catch (err) {
    return handleError(res, err);
  }
});

app.get('/health', (req, res) => {
  res.json({ ok: true, browserConnected: Boolean(browserManager.browser) });
});

/**
 * POST /find
 * Only needs the XML to inspect shape/edge geometry — it never needs a
 * rendered SVG at all, so this calls createXmlFromJson, not
 * createSvgFromJson. That skips the Puppeteer/Chromium render step
 * entirely for this endpoint, which is the "not optimized" part: the
 * original code built a full XML pipeline correctly, but there's no
 * reason for /find specifically to pay the SVG-render cost since it only
 * reads <bpmndi:BPMNShape>/<bpmndi:BPMNEdge> geometry from the XML.
 */
app.post('/find', async (req, res) => {
  try {
    const parsed = requireJsonBody(req, res);
    if (!parsed) return;

    const { startPoint, endPoint } = req.query;
    if (typeof startPoint !== "string" || typeof endPoint !== "string") {
      return res.status(400).json({ error: "startPoint and endPoint query parameters are required." });
    }

    const parsePoint = (str) => {
      const parts = str.split(",").map(Number);
      if (parts.length !== 2 || parts.some(Number.isNaN)) return null;
      return { x: parts[0], y: parts[1] };
    };

    const p1 = parsePoint(startPoint);
    const p2 = parsePoint(endPoint);
    if (!p1 || !p2) {
      return res.status(400).json({ error: "startPoint and endPoint must be in 'x,y' numeric format." });
    }

    const finalXml = await createXmlFromJson(parsed);
    const parser = new DOMParser();
    const xmlDoc = parser.parseFromString(finalXml, "text/xml");

    const minX = Math.min(p1.x, p2.x);
    const maxX = Math.max(p1.x, p2.x);
    const minY = Math.min(p1.y, p2.y);
    const maxY = Math.max(p1.y, p2.y);

    // ---- Shapes ----
    const shapes = Array.from(xmlDoc.getElementsByTagName("bpmndi:BPMNShape"));
    const selectedIds = new Set();

    shapes.forEach(shape => {
      const boundsList = shape.getElementsByTagName("dc:Bounds");
      if (!boundsList.length) return;
      const bounds = boundsList[0];

      const x = parseFloat(bounds.getAttribute("x"));
      const y = parseFloat(bounds.getAttribute("y"));
      const width = parseFloat(bounds.getAttribute("width"));
      const height = parseFloat(bounds.getAttribute("height"));

      const isInside = x >= minX && (x + width) <= maxX && y >= minY && (y + height) <= maxY;

      if (isInside) {
        selectedIds.add(shape.getAttribute("bpmnElement"));
      }
    });

    // ---- Edges ----
    const edges = Array.from(xmlDoc.getElementsByTagName("bpmndi:BPMNEdge"));
    const pointInBox = (x, y) => x >= minX && x <= maxX && y >= minY && y <= maxY;

    edges.forEach(edge => {
      const waypointNodes = Array.from(edge.getElementsByTagName("di:waypoint"));
      if (!waypointNodes.length) return;

      const waypoints = waypointNodes.map(wp => ({
        x: parseFloat(wp.getAttribute("x")),
        y: parseFloat(wp.getAttribute("y")),
      }));

      const touchesBox = waypoints.some(wp => pointInBox(wp.x, wp.y));
      if (touchesBox) {
        selectedIds.add(edge.getAttribute("bpmnElement"));
      }
    });

    // ---- Map ids back to original JSON model ----
    const { result, notFound } = extractSelectedElements(parsed, selectedIds);

    return res.json(result);
  } catch (err) {
    return handleError(res, err);
  }
});

let server;

async function start() {
  // Warm the browser up at boot, not on the first request, so the first
  // real conversion isn't slow.
  await browserManager.launch();

  server = app.listen(PORT, HOST, () => {
    console.log(`bpmn-svg-service listening on ${HOST}:${PORT}`);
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