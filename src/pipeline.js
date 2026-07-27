'use strict';

// These functions already exist in your codebase. Point this require
// at wherever utils.js actually lives relative to this service — e.g. if
// you copy utils.js into this project root, this path is correct as-is.
const { jsonToBpmnXml, layoutProcess, restoreFlows } = require('../utils');
const { validateBpmnJson } = require('./validator');
const { renderXmlToSvg } = require('./render');
const sharp = require('sharp');

/**
 * Thrown when validateBpmnJson() reports the model is invalid.
 * Carries the full `errors` array from the validator so callers (e.g. the
 * HTTP layer) can decide how to present it, instead of only getting a
 * flattened message string.
 */
class ValidationError extends Error {
  constructor(errors) {
    super(
      'BPMN model validation failed: ' +
      errors.map(e => `[${e.rule}] ${e.message}`).join('; ')
    );
    this.name = 'ValidationError';
    this.errors = errors;
  }
}

/**
 * Step 1 — validate only.
 * Runs validateBpmnJson and throws ValidationError if the model is
 * invalid. Returns the (unmodified) parsed model on success so it can be
 * passed straight into createXmlFromJson without re-validating.
 *
 * @param {object} parsed - already-parsed JSON BPMN model
 * @returns {object} the same model, once confirmed valid
 * @throws {ValidationError} if the model fails validation
 */
function validateJson(parsed) {
  const result = validateBpmnJson(parsed);
  console.log('Validation result:', result);

  if (!result.valid) {
    throw new ValidationError(result.errors);
  }

  return parsed;
}

/**
 * Step 2 — JSON -> BPMN XML.
 * Validates first (via validateJson) so jsonToBpmnXml never has to deal
 * with a malformed model — it has no defensive checks of its own, and a
 * bad model (missing lane, dangling flow reference, duplicate id, etc.)
 * would otherwise surface as an opaque crash deep in the pipeline instead
 * of a clean, structured ValidationError.
 *
 * @param {object} parsed - already-parsed JSON BPMN model
 * @returns {Promise<string>} final BPMN 2.0 XML, with layout + flows restored
 * @throws {ValidationError} if the model fails validation
 */
async function createXmlFromJson(parsed) {
  validateJson(parsed);

  const basicXml = jsonToBpmnXml(parsed);
  const diagramWithLayoutXML = await layoutProcess(basicXml);
  const finalXml = restoreFlows(diagramWithLayoutXML, parsed);
  return finalXml;
}

/**
 * Step 3 — JSON -> rendered image (SVG, or JPEG when requested).
 * Builds on createXmlFromJson, so validation + XML generation only ever
 * happen in one place. Only calls into the Puppeteer/Chromium renderer
 * (the expensive step) once XML generation has already succeeded.
 *
 * @param {object} parsed - already-parsed JSON BPMN model
 * @param {{format?: 'svg'|'jpeg'|'jpg'}} [options]
 * @returns {Promise<{ buffer: Buffer|string, contentType: string, warnings: string[] }>}
 * @throws {ValidationError} if the model fails validation
 * @throws {BpmnRenderError} if rendering fails
 */
async function createSvgFromJson(parsed, options = {}) {
  const format = (options.format || 'svg').toLowerCase();

  const finalXml = await createXmlFromJson(parsed);
  const { svg, warnings } = await renderXmlToSvg(finalXml);

  if (format === 'svg') {
    return { buffer: svg, contentType: 'image/svg+xml', warnings };
  }

  const jpegBuffer = await sharp(Buffer.from(svg))
    .flatten({ background: '#ffffff' })
    .jpeg({ quality: 100 })
    .toBuffer();

  return { buffer: jpegBuffer, contentType: 'image/jpeg', warnings };
}

module.exports = {
  validateJson,
  createXmlFromJson,
  createSvgFromJson,
  ValidationError,
  // Kept as an alias so any other file that still imports jsonModelToXml
  // doesn't break — remove once you've confirmed nothing else references it.
  jsonModelToXml: createXmlFromJson,
};