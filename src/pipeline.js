'use strict';

// These three functions already exist in your codebase. Point this require
// at wherever utils.js actually lives relative to this service — e.g. if
// you copy utils.js into this project root, this path is correct as-is.
const { jsonToBpmnXml, layoutProcess, restoreFlows } = require('../utils');

/**
 * Runs your existing JSON -> BPMN XML pipeline, unchanged.
 *
 * @param {object} parsed - already-parsed JSON BPMN model
 * @returns {Promise<string>} final BPMN 2.0 XML, with layout + flows restored
 */
async function jsonModelToXml(parsed) {
  const basicXml = jsonToBpmnXml(parsed);
  const diagramWithLayoutXML = await layoutProcess(basicXml);
  const finalXml = restoreFlows(diagramWithLayoutXML, parsed);
  return finalXml;
}

module.exports = { jsonModelToXml };
