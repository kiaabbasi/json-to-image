// utils.js
const { layoutProcess } = require('yet-another-bpmn-auto-layout');

/**
 * jsonToBpmnXml.js
 *
 * Converts the application JSON format → BPMN 2.0 XML string (semantic layer only).
 * The <bpmndi:BPMNDiagram> section is left as a stub — the layout step fills it in.
 *
 * BPMN structure produced
 * ───────────────────────
 *   <definitions>
 *     <collaboration>                 one <participant> per pool
 *       <participant …/>              + all <messageFlow>s (cross-pool)
 *       <messageFlow …/>
 *     </collaboration>
 *
 *     <process …>                     one per pool
 *       <laneSet>
 *         <lane> <flowNodeRef/> … </lane>
 *       </laneSet>
 *       <!-- flow nodes (startEvent / endEvent / userTask / serviceTask /
 *            exclusiveGateway / parallelGateway /
 *            intermediateThrowEvent / intermediateCatchEvent) -->
 *       <!-- sequenceFlows  (with optional <conditionExpression>) -->
 *     </process>
 *
 *     <bpmndi:BPMNDiagram>            stub — layout step populates this
 *   </definitions>
 */

function jsonToBpmnXml(data) {
    let { pools, lanes, nodes, sequenceFlows, messageFlows, dataObjects, dataStores, dataAssociations } = data;



    // layouter is not suprot messageFlow i convert them and affter layout i return them back  on preRenderProssesing
    sequenceFlows = [...sequenceFlows, ...messageFlows, ...dataAssociations]
    nodes = [...nodes, ...dataStores, ...dataObjects]

    // ─── Tiny utilities ──────────────────────────────────────────────────────

    /** Group an array into a Map<key, item[]> using a key function. */
    function groupBy(arr, keyFn) {
        const map = new Map();
        for (const item of arr) {
            const k = keyFn(item);
            if (!map.has(k)) map.set(k, []);
            map.get(k).push(item);
        }
        return map;
    }

    /** Append val to the list stored at map[key], creating it if needed. */
    function pushTo(map, key, val) {
        if (!map.has(key)) map.set(key, []);
        map.get(key).push(val);
    }

    /** Escape special XML characters for attributes and text content. */
    function esc(s) {
        return String(s ?? '')
            .replace(/&/g, '&amp;')
            .replace(/"/g, '&quot;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;');
    }

    /** Prepend `n` spaces to every line of a (possibly multi-line) string. */
    function indentBlock(str, n) {
        const pad = ' '.repeat(n);
        return str.split('\n').map(l => pad + l).join('\n');
    }

    // ─── Lookup & grouping structures ────────────────────────────────────────

    const laneById = new Map(lanes.map(l => [l.id, l]));
    const nodeById = new Map(nodes.map(n => [n.id, n]));

    /** Returns the pool id that owns a given node id. */
    const nodePoolId = id => laneById.get(nodeById.get(id)?.lane)?.pool ?? null;

    const lanesByPool = groupBy(lanes, l => l.pool);
    const nodesByLane = groupBy(nodes, n => n.lane);

    // Each sequenceFlow belongs to the pool of its source node.
    // (All sequence flows in valid BPMN stay within a single pool;
    //  cross-pool communication uses messageFlows in the collaboration.)
    const sfByPool = groupBy(sequenceFlows, sf => nodePoolId(sf.source));

    // Per-node incoming / outgoing sequence-flow id lists
    const incoming = new Map();   // nodeId → sfId[]
    const outgoing = new Map();   // nodeId → sfId[]
    for (const sf of sequenceFlows) {
        pushTo(outgoing, sf.source, sf.id);
        pushTo(incoming, sf.target, sf.id);
    }

    // ─── JSON type → BPMN element tag ────────────────────────────────────────

    const BPMN_TAG = {
        // ─── Events ─────────────────────────────────────
        startEvent: 'startEvent',
        endEvent: 'endEvent',

        intermediateThrowEvent: 'intermediateThrowEvent',
        intermediateCatchEvent: 'intermediateCatchEvent',

        messageIntermediateThrowEvent: 'intermediateThrowEvent',
        messageIntermediateCatchEvent: 'intermediateCatchEvent',

        timerIntermediateCatchEvent: 'intermediateCatchEvent',
        errorIntermediateThrowEvent: 'intermediateThrowEvent',
        signalIntermediateThrowEvent: 'intermediateThrowEvent',
        signalIntermediateCatchEvent: 'intermediateCatchEvent',

        boundaryEvent: 'boundaryEvent',

        // ─── Tasks ───────────────────────────────────────
        task: 'task',
        userTask: 'userTask',
        serviceTask: 'serviceTask',
        scriptTask: 'scriptTask',
        manualTask: 'manualTask',
        sendTask: 'sendTask',
        receiveTask: 'receiveTask',
        businessRuleTask: 'businessRuleTask',

        // ─── Subprocess / Activities ────────────────────
        subProcess: 'subProcess',
        callActivity: 'callActivity',

        transaction: 'transaction',
        adHocSubProcess: 'subProcess',

        // ─── Gateways ────────────────────────────────────
        exclusiveGateway: 'exclusiveGateway',
        parallelGateway: 'parallelGateway',
        inclusiveGateway: 'inclusiveGateway',
        eventBasedGateway: 'eventBasedGateway',
        complexGateway: 'complexGateway',

        // ─── Data ────────────────────────────────────────
        dataObjectReference: 'dataObjectReference',
        dataStoreReference: 'dataStoreReference',

    };

    // ─── Element builders ────────────────────────────────────────────────────
    // Each builder returns a 0-indented string (possibly multi-line).
    // The caller uses indentBlock() to place it inside the document.

    function buildNode(n) {
        const tag = BPMN_TAG[n.type]
        if (!tag) return `<!-- UNSUPPORTED NODE TYPE: ${n.type} (id="${n.id}") -->`;

        const nameAttr = n.label ? ` name="${esc(n.label)}"` : '';

        // Child element order: <incoming> … <outgoing> … <eventDefinition/>
        const children = [
            ...(incoming.get(n.id) ?? []).map(id => `<incoming>${id}</incoming>`),
            ...(outgoing.get(n.id) ?? []).map(id => `<outgoing>${id}</outgoing>`),
        ];

        if (
            n.type === 'messageIntermediateThrowEvent' ||
            n.type === 'messageIntermediateCatchEvent'
        ) {
            // Give the event definition its own id so BPMN tools can reference it
            children.push(`<messageEventDefinition id="msgDef_${n.id}"/>`);
        }

        if (children.length === 0) {
            return `<${tag} id="${n.id}"${nameAttr}/>`;
        }

        return [
            `<${tag} id="${n.id}"${nameAttr}>`,
            ...children.map(c => `  ${c}`),
            `</${tag}>`,
        ].join('\n');
    }

    function buildSequenceFlow(sf) {
        const nameAttr = sf.condition ? ` name="${esc(sf.condition)}"` : '';
        const open = `<sequenceFlow id="${sf.id}"${nameAttr} sourceRef="${sf.source}" targetRef="${sf.target}"`;

        if (!sf.condition) return `${open}/>`;

        // Conditional flow: add a <conditionExpression> child
        return [
            `${open}>`,
            `  <conditionExpression xsi:type="tFormalExpression">${esc(sf.condition)}</conditionExpression>`,
            `</sequenceFlow>`,
        ].join('\n');
    }

    // ─── Build the full XML document ──────────────────────────────────────────

    const xml = [];

    xml.push(`<?xml version="1.0" encoding="UTF-8"?>`);
    xml.push(`<definitions`);
    xml.push(`  xmlns="http://www.omg.org/spec/BPMN/20100524/MODEL"`);
    xml.push(`  xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"`);
    xml.push(`  xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI"`);
    xml.push(`  xmlns:dc="http://www.omg.org/spec/DD/20100524/DC"`);
    xml.push(`  xmlns:di="http://www.omg.org/spec/DD/20100524/DI"`);
    xml.push(`  id="Definitions_1"`);
    xml.push(`  targetNamespace="http://bpmn.io/schema/bpmn">`);
    xml.push('');

    // ── <collaboration> ───────────────────────────────────────────────────────

    xml.push('  <collaboration id="collaboration_1">');
    xml.push('');

    // Pools → participants
    xml.push('    <!-- Participants (one per pool, each backed by its own <process>) -->');
    for (const pool of pools) {
        xml.push(`    <participant id="${pool.id}" name="${esc(pool.label)}" processRef="process_${pool.id}"/>`);
    }
    xml.push('');


    xml.push('');
    xml.push('  </collaboration>');
    xml.push('');

    // ── One <process> per pool ────────────────────────────────────────────────

    for (const pool of pools) {
        const poolLanes = lanesByPool.get(pool.id) ?? [];
        const poolSFs = sfByPool.get(pool.id) ?? [];

        xml.push(`  <!-- ═══════════════════ Pool: ${pool.label} ═══════════════════ -->`);
        xml.push(`  <process id="process_${pool.id}" name="${esc(pool.label)}" isExecutable="false">`);
        xml.push('');

        // ── LaneSet: registers each lane and its nodes with the process ─────────
        xml.push(`    <laneSet id="laneSet_${pool.id}">`);
        for (const lane of poolLanes) {
            xml.push(`      <lane id="${lane.id}" name="${esc(lane.label)}">`);
            for (const n of (nodesByLane.get(lane.id) ?? [])) {
                xml.push(`        <flowNodeRef>${n.id}</flowNodeRef>`);
            }
            xml.push(`      </lane>`);
        }
        xml.push(`    </laneSet>`);
        xml.push('');

        // ── Flow nodes (grouped by lane for readability) ─────────────────────────
        for (const lane of poolLanes) {
            const laneNodes = nodesByLane.get(lane.id) ?? [];
            if (laneNodes.length === 0) continue;

            xml.push(`    <!-- ─── Lane: ${lane.label} ─── -->`);
            for (const n of laneNodes) {
                xml.push(indentBlock(buildNode(n), 4));
            }
            xml.push('');
        }

        // ── Sequence flows for this pool ─────────────────────────────────────────
        if (poolSFs.length > 0) {
            xml.push('    <!-- Sequence flows -->');
            for (const sf of poolSFs) {
                xml.push(indentBlock(buildSequenceFlow(sf), 4));
            }
            xml.push('');
        }

        xml.push('  </process>');
        xml.push('');
    }

    // ── DI stub (the layout step will replace the comment with real shapes/edges)
    xml.push('  <bpmndi:BPMNDiagram id="BPMNDiagram_1">');
    xml.push('    <bpmndi:BPMNPlane id="BPMNPlane_1" bpmnElement="collaboration_1">');
    xml.push('      <!-- TODO: BPMNShape and BPMNEdge elements go here after layout -->');
    xml.push('    </bpmndi:BPMNPlane>');
    xml.push('  </bpmndi:BPMNDiagram>');
    xml.push('');
    xml.push('</definitions>');

    return xml.join('\n');
}


// ─── Quick test ───────────────────────────────────────────────────────────────
// Uncomment to run with Node.js:
//
//   const data = require('./yourDiagram.json');
//   console.log(jsonToBpmnXml(data));


/**
 * restoreMessageFlows.js
 *
 * After the layout step (which requires all flows to be sequenceFlows in one
 * process), this function converts the message-flow edges back to proper
 * BPMN <messageFlow> elements inside <collaboration>.
 *
 * For each message flow it:
 *   1. Removes the <sequenceFlow id="X" .../> element
 *   2. Strips <outgoing>X</outgoing> from the source node
 *   3. Strips <incoming>X</incoming> from the target node
 *   4. Inserts <messageFlow id="X" .../> into <collaboration>
 *
 * The <BPMNEdge> entries in the diagram section are left untouched —
 * they reference by element id and work for both flow types.
 *
 * ─── How message flows are identified ─────────────────────────────────────
 * Two sources, merged and de-duplicated:
 *   a) json.messageFlows  — explicit list in the JSON model
 *   b) Any entry in json.sequenceFlows whose source and target nodes belong
 *      to different pools (auto-detected cross-pool flows)
 *
 * @param  {string} xmlString  The laid-out BPMN XML
 * @param  {object} json       The original JSON model
 * @returns {string}           Updated XML with proper messageFlow elements
 */
function restoreFlows(xmlString, json) {

    // ─── Build pool-lookup helpers ──────────────────────────────────────────
    const laneById = new Map((json.lanes ?? []).map(l => [l.id, l]));
    const nodeById = new Map((json.nodes ?? []).map(n => [n.id, n]));
    const nodePoolId = id => laneById.get(nodeById.get(id)?.lane)?.pool ?? null;

    // ─── Collect message-flow definitions ──────────────────────────────────
    const seen = new Set();
    const msgFlows = [];

    for (const mf of (json.messageFlows ?? [])) {
        if (!seen.has(mf.id)) { seen.add(mf.id); msgFlows.push(mf); }
    }

    for (const sf of (json.sequenceFlows ?? [])) {
        if (seen.has(sf.id)) continue;

        const sp = nodePoolId(sf.source);
        const tp = nodePoolId(sf.target);

        if (sp !== null && tp !== null && sp !== tp) {
            seen.add(sf.id);
            msgFlows.push(sf);
        }
    }

    // ─── NEW: Collect data associations ────────────────────────────────────
    const associations = [];
    const assocSeen = new Set();

    for (const da of (json.dataAssociations ?? [])) {
        if (!assocSeen.has(da.id)) {
            assocSeen.add(da.id);
            associations.push(da);
        }
    }

    if (msgFlows.length === 0 && associations.length === 0) return xmlString;

    // ─── XML attribute-escape helper ───────────────────────────────────────
    const esc = s => String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/"/g, '&quot;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');

    let xml = xmlString;

    // ─── Remove sequenceFlow leftovers (for message flows) ────────────────
    for (const mf of msgFlows) {
        const { id } = mf;

        xml = xml.replace(new RegExp(`\\s*<outgoing>${id}</outgoing>`, 'g'), '');
        xml = xml.replace(new RegExp(`\\s*<incoming>${id}</incoming>`, 'g'), '');

        xml = xml.replace(
            new RegExp(`[ \\t]*<sequenceFlow[^>]*\\bid="${id}"[^>]*/>[\\r\\n]*`, 'g'),
            ''
        );

        xml = xml.replace(
            new RegExp(`[ \\t]*<sequenceFlow[^>]*\\bid="${id}"[^>]*>[\\s\\S]*?</sequenceFlow>[\\r\\n]*`, 'g'),
            ''
        );
    }

    // ─── Remove dataAssociation leftovers (NEW) ───────────────────────────
    for (const a of associations) {
        const { id } = a;

        xml = xml.replace(new RegExp(`\\s*<outgoing>${id}</outgoing>`, 'g'), '');
        xml = xml.replace(new RegExp(`\\s*<incoming>${id}</incoming>`, 'g'), '');

        xml = xml.replace(
            new RegExp(`[ \\t]*<dataAssociation[^>]*\\bid="${id}"[^>]*/>[\\r\\n]*`, 'g'),
            ''
        );

        xml = xml.replace(
            new RegExp(`[ \\t]*<dataAssociation[^>]*\\bid="${id}"[^>]*>[\\s\\S]*?</dataAssociation>[\\r\\n]*`, 'g'),
            ''
        );
    }

    // ─── Build <messageFlow> elements ──────────────────────────────────────
    const mfXml = msgFlows
        .map(mf => {
            const nameAttr = mf.label ? ` name="${esc(mf.label)}"` : '';
            return `    <messageFlow id="${mf.id}"${nameAttr} sourceRef="${mf.source}" targetRef="${mf.target}"/>`;
        })
        .join('\n');

    // ─── Build <association> elements (NEW) ────────────────────────────────
    const assocXml = associations
        .map(a => {
            const nameAttr = a.label ? ` name="${esc(a.label)}"` : '';
            return `    <association id="${a.id}"${nameAttr} sourceRef="${a.source}" targetRef="${a.target}"/>`;
        })
        .join('\n');

    // ─── Insert before </collaboration> ───────────────────────────────────
    xml = xml.replace(
        /(\s*<\/collaboration>)/,
        `\n\n    <!-- Message flows (restored after layout) -->\n${mfXml}\n\n    <!-- Data associations (restored after layout) -->\n${assocXml}\n  </collaboration>`
    );

    return xml;
}

/**
 * Builds a lookup: elementId -> { listName, item }
 * so we can find where any id lives in the JSON model.
 */
function buildElementIndex(jsonModel) {
    const index = new Map();

    const listNames = [
        "pools",
        "lanes",
        "nodes",
        "sequenceFlows",
        "messageFlows",
        "dataObjects",
        "dataStores",
        "dataAssociations",
    ];

    listNames.forEach(listName => {
        const list = jsonModel[listName];
        if (!Array.isArray(list)) return;

        list.forEach(item => {
            if (item && item.id) {
                index.set(item.id, { listName, item });
            }
        });
    });

    return index;
}

/**
 * Given the full JSON model and a set of selected element ids,
 * returns a JSON object with the same shape, containing only
 * the selected elements (plus pools/lanes if referenced).
 */
function extractSelectedElements(jsonModel, selectedIds) {
    const index = buildElementIndex(jsonModel);
    const idSet = new Set(selectedIds);

    const result = {
        pools: [],
        lanes: [],
        nodes: [],
        sequenceFlows: [],
        messageFlows: [],
        dataObjects: [],
        dataStores: [],
        dataAssociations: [],
    };

    const notFound = [];

    idSet.forEach(id => {
        const entry = index.get(id);
        if (!entry) {
            notFound.push(id);
            return;
        }
        result[entry.listName].push(id);
    });

    return { result, notFound };
}





module.exports = { jsonToBpmnXml, layoutProcess, restoreFlows, extractSelectedElements };