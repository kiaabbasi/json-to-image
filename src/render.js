'use strict';

const path = require('path');
const browserManager = require('./browserManager');

// Local path to the prebuilt bpmn-js viewer bundle. Using the file on disk
// (instead of pulling it from a CDN) means this works fully offline and
// never breaks because some external URL changed or went down.
const BPMN_VIEWER_PATH = path.join(
  __dirname,
  '..',
  'node_modules',
  'bpmn-js',
  'dist',
  'bpmn-modeler.development.js'
);

const BLANK_HTML = '<!DOCTYPE html><html><body><div id="canvas" style="width:1600px;height:1200px"></div></body></html>';

class BpmnRenderError extends Error {
  constructor(message, { cause, warnings } = {}) {
    super(message);
    this.name = 'BpmnRenderError';
    this.cause = cause;
    this.warnings = warnings;
  }
}

/**
 * Renders BPMN 2.0 XML to an SVG string using a real headless browser
 * running bpmn-js (the same renderer bpmn.io itself uses).
 *
 * @param {string} xml - valid BPMN 2.0 XML (with DI / layout info)
 * @returns {Promise<string>} svg markup
 */
async function renderXmlToSvg(xml) {
  if (!xml || typeof xml !== 'string') {
    throw new BpmnRenderError('xml must be a non-empty string');
  }

  return browserManager.withPage(async (page) => {
    // Surface in-page console errors / page crashes in our own logs —
    // otherwise failures inside bpmn-js are invisible.
    page.on('pageerror', (err) => {
      console.error('[bpmn-render] page error:', err.message);
    });

    await page.setContent(BLANK_HTML, { waitUntil: 'domcontentloaded' });
    await page.addScriptTag({ path: BPMN_VIEWER_PATH });

    const result = await page.evaluate(async (xmlString) => {
      try {
        // eslint-disable-next-line no-undef
        const viewer = new BpmnJS({ container: '#canvas' });
        const { warnings } = await viewer.importXML(xmlString);
        const { svg } = await viewer.saveSVG();
        viewer.destroy();
        return { ok: true, svg, warnings };
      } catch (err) {
        return { ok: false, error: err.message, stack: err.stack };
      }
    }, xml);

    if (!result.ok) {
      throw new BpmnRenderError(`bpmn-js failed to render diagram: ${result.error}`, {
        cause: result.stack
      });
    }

    return { svg: result.svg, warnings: result.warnings || [] };
  });
}

module.exports = { renderXmlToSvg, BpmnRenderError };
