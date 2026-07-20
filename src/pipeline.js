'use strict';

// These functions already exist in your codebase. Point this require
// at wherever utils.js actually lives relative to this service — e.g. if
// you copy utils.js into this project root, this path is correct as-is.
const { jsonToBpmnXml, validateBpmnJson, layoutProcess, restoreFlows } = require('../utils');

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
 * Runs your existing JSON -> BPMN XML pipeline.
 *
 * Validation now runs FIRST, before jsonToBpmnXml touches the model. This
 * matters because jsonToBpmnXml has no defensive checks of its own — a
 * malformed model (missing lane, dangling flow reference, duplicate id,
 * etc.) can make it throw a raw, unhelpful JS error (e.g. "Cannot read
 * properties of undefined") before validateBpmnJson ever runs. Validating
 * first guarantees you always get the clean, structured validation error
 * instead of an opaque crash from deeper in the pipeline.
 *
 * @param {object} parsed - already-parsed JSON BPMN model
 * @returns {Promise<string>} final BPMN 2.0 XML, with layout + flows restored
 * @throws {ValidationError} if the model fails validation
 */
async function jsonModelToXml(parsed) {
  const result = validateBpmnJson(parsed);
  console.log('Validation result:', result);

  if (!result.valid) {
    throw new ValidationError(result.errors);
  }

  const basicXml = jsonToBpmnXml(parsed);
  const diagramWithLayoutXML = await layoutProcess(basicXml);
  const finalXml = restoreFlows(diagramWithLayoutXML, parsed);
  return finalXml;
}

module.exports = { jsonModelToXml, ValidationError };