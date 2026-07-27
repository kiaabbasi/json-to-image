const ALLOWED_NODE_TYPES = [
    // ─── Events ─────────────────────────────────────
    "startEvent",
    "endEvent",

    "intermediateThrowEvent",
    "intermediateCatchEvent",

    "messageIntermediateThrowEvent",
    "messageIntermediateCatchEvent",

    "timerIntermediateCatchEvent",
    "errorIntermediateThrowEvent",
    "signalIntermediateThrowEvent",
    "signalIntermediateCatchEvent",

    "boundaryEvent",

    // ─── Tasks ───────────────────────────────────────
    "task",
    "userTask",
    "serviceTask",
    "scriptTask",
    "manualTask",
    "sendTask",
    "receiveTask",
    "businessRuleTask",

    // ─── Subprocess / Activities ────────────────────
    "subProcess",
    "callActivity",

    "transaction",
    "adHocSubProcess",

    // ─── Gateways ────────────────────────────────────
    "exclusiveGateway",
    "parallelGateway",
    "inclusiveGateway",
    "eventBasedGateway",
    "complexGateway",
];

const ALLOWED_DATA_OBJECT_TYPES = [
    "dataObjectReference",
    "dataStoreReference"
];
const REQUIRED_KEYS = [
    "pools",
    "lanes",
    "nodes",
    "sequenceFlows",
    "messageFlows",
    "dataObjects",
    "dataStores",
    "dataAssociations",
];

/* ── Reachability helpers ─────────────────────────────────────
   Build adjacency lists ONCE (O(V+E)), then run a single BFS per
   direction seeded from ALL start/end nodes at once (O(V+E) each).
   Total cost: O(V+E), vs. O(V·(V+E)) for a fresh per-node DFS walk
   with no memoization. This also sidesteps cycle-handling issues
   that a naive recursive+memoized DFS runs into (gateways can loop). */

function buildAdjacency(nodes, sequenceFlows) {
    const forward = new Map();
    const backward = new Map();
    nodes.forEach(n => {
        forward.set(n.id, []);
        backward.set(n.id, []);
    });
    sequenceFlows.forEach(f => {
        if (forward.has(f.source)) forward.get(f.source).push(f.target);
        if (backward.has(f.target)) backward.get(f.target).push(f.source);
    });
    return { forward, backward };
}

function bfsReachable(seedIds, adjacency) {
    const visited = new Set(seedIds);
    const queue = [...seedIds];
    let head = 0; // index pointer instead of shift() -> avoids O(n) dequeue
    while (head < queue.length) {
        const current = queue[head++];
        const neighbors = adjacency.get(current) ?? [];
        for (const next of neighbors) {
            if (!visited.has(next)) {
                visited.add(next);
                queue.push(next);
            }
        }
    }
    return visited;
}

function validateBpmnJson(model) {


    const errors = [];
    const modelKeys = Object.keys(model ?? {});

    REQUIRED_KEYS.forEach(key => {
        if (!(key in model)) {
            errors.push({ rule: "MISSING_KEY", message: `Missing required key "${key}"`, path: key });
        } else if (!Array.isArray(model[key])) {
            errors.push({ rule: "INVALID_KEY_TYPE", message: `"${key}" must be an array`, path: key });
        }
    });

    const extraKeys = modelKeys.filter(k => !REQUIRED_KEYS.includes(k));
    extraKeys.forEach(key => {
        errors.push({ rule: "UNEXPECTED_KEY", message: `Unexpected key "${key}" is not allowed`, path: key });
    });
    /* 1. Pool validation — exactly one pool, period. */
    if (!Array.isArray(model.pools) || model.pools.length !== 1) {
        errors.push({ rule: "POOLS_REQUIRED", message: "Exactly one pool is required", path: "pools" });
    }

    /* 2. Lane validation */
    if (!Array.isArray(model.lanes) || model.lanes.length === 0) {
        errors.push({ rule: "LANE_REQUIRED", message: "At least one lane is required", path: "lanes" });
    }

    /* 3. Merge nodes + data objects/stores BEFORE validating, since this is
          the shape jsonToBpmnXml actually renders. */
    const allNodes = [
        ...(model.nodes ?? []),
        ...(model.dataObjects ?? []),
        ...(model.dataStores ?? []),
    ];

    if (allNodes.length === 0) {
        errors.push({ rule: "NODE_REQUIRED", message: "Nodes are required", path: "nodes" });
        return { valid: false, errors };
    }

    const nodeIds = new Set(allNodes.map(n => n.id));

    /* 3b. Duplicate node id check */
    const seenIds = new Map();
    allNodes.forEach(n => {
        seenIds.set(n.id, (seenIds.get(n.id) ?? 0) + 1);
    });
    seenIds.forEach((count, id) => {
        if (count > 1) {
            errors.push({ rule: "DUPLICATE_NODE_ID", message: `Node id ${id} used ${count} times`, node: id });
        }
    });

    const ALL_ALLOWED_TYPES = [...ALLOWED_NODE_TYPES, ...ALLOWED_DATA_OBJECT_TYPES];

    /* 4. Node type + lane validation */
    allNodes.forEach(node => {
        if (!ALL_ALLOWED_TYPES.includes(node.type)) {
            errors.push({ rule: "INVALID_NODE_TYPE", message: `Node type ${node.type} is not allowed`, node: node.id });
        }

        const laneExists = model.lanes?.some(lane => lane.id === node.lane);
        if (!laneExists) {
            errors.push({ rule: "INVALID_NODE_LANE", message: `Lane ${node.lane} does not exist`, node: node.id });
        }
    });

    /* 5. Start / End validation */
    if (!model.nodes?.some(n => n.type === "startEvent")) {
        errors.push({ rule: "MISSING_START_EVENT", message: "Start event is required", path: "nodes" });
    }
    if (!model.nodes?.some(n => n.type === "endEvent")) {
        errors.push({ rule: "MISSING_END_EVENT", message: "End event is required", path: "nodes" });
    }

    /* 5b. Reachability — every control-flow node must be reachable FROM a
           start event and must be able to reach AN end event. Adjacency is
           built once, then two BFS passes (forward from all starts,
           backward from all ends) instead of a per-node walk.
           Only model.nodes participate — dataObjects/dataStores connect via
           dataAssociations, not sequenceFlows, so they're excluded here.
           boundaryEvent nodes typically have no incoming sequenceFlow (they
           attach to an activity's boundary), so they're exempted from the
           "reachable from start" side of the check. */
    const controlFlowNodes = model.nodes ?? [];
    const { forward, backward } = buildAdjacency(controlFlowNodes, model.sequenceFlows ?? []);

    const startIds = controlFlowNodes.filter(n => n.type === "startEvent").map(n => n.id);
    const endIds = controlFlowNodes.filter(n => n.type === "endEvent").map(n => n.id);

    const reachableFromStart = bfsReachable(startIds, forward);
    const canReachEnd = bfsReachable(endIds, backward);

    /* 5c. Dead-ended start/end events — explicit, targeted checks.
           A start event with zero outgoing edges is technically its own
           BFS seed, so 5b alone won't flag it under UNREACHABLE_FROM_START;
           it would only surface indirectly as CANNOT_REACH_END, which
           doesn't say WHY. Same story for an end event with no incoming
           edge — it would only surface as UNREACHABLE_FROM_START with no
           indication the real problem is "nothing points at this end".
           These checks are O(1) per start/end node since forward/backward
           adjacency lists are already built. */
    startIds.forEach(id => {
        if ((forward.get(id) ?? []).length === 0) {
            errors.push({
                rule: "START_EVENT_NO_OUTGOING",
                message: `Start event ${id} has no outgoing sequence flow`,
                node: id
            });
        }
    });
    endIds.forEach(id => {
        if ((backward.get(id) ?? []).length === 0) {
            errors.push({
                rule: "END_EVENT_NO_INCOMING",
                message: `End event ${id} has no incoming sequence flow`,
                node: id
            });
        }
    });

    controlFlowNodes.forEach(node => {
        if (node.type !== "boundaryEvent" && !reachableFromStart.has(node.id)) {
            errors.push({
                rule: "UNREACHABLE_FROM_START",
                message: `Node ${node.id} is not reachable from any start event`,
                node: node.id
            });
        }
        if (!canReachEnd.has(node.id)) {
            errors.push({
                rule: "CANNOT_REACH_END",
                message: `Node ${node.id} cannot reach any end event`,
                node: node.id
            });
        }
    });

    /* 6. Merge sequenceFlows + messageFlows + dataAssociations, same reasoning as nodes. */
    const allFlows = [
        ...(model.sequenceFlows ?? []).map(f => ({ ...f, _kind: "sequenceFlow" })),
        ...(model.messageFlows ?? []).map(f => ({ ...f, _kind: "messageFlow" })),
        ...(model.dataAssociations ?? []).map(f => ({ ...f, _kind: "dataAssociation" })),
    ];

    /* 6a. Duplicate flow id check */
    const seenFlowIds = new Map();
    allFlows.forEach(f => seenFlowIds.set(f.id, (seenFlowIds.get(f.id) ?? 0) + 1));
    seenFlowIds.forEach((count, id) => {
        if (count > 1) {
            errors.push({ rule: "DUPLICATE_FLOW_ID", message: `Flow id ${id} used ${count} times`, flow: id });
        }
    });

    /* 6b. Source/target existence — every flow (including messageFlow) must
           point at a real node id now that blackbox pools are gone. */
    allFlows.forEach(flow => {
        if (!nodeIds.has(flow.source)) {
            errors.push({
                rule: flow._kind === "messageFlow" ? "INVALID_MESSAGE_FLOW_SOURCE" : "INVALID_FLOW_SOURCE",
                message: `Source ${flow.source} not found`,
                flow: flow.id
            });
        }
        if (!nodeIds.has(flow.target)) {
            errors.push({
                rule: flow._kind === "messageFlow" ? "INVALID_MESSAGE_FLOW_TARGET" : "INVALID_FLOW_TARGET",
                message: `Target ${flow.target} not found`,
                flow: flow.id
            });
        }
    });

    /* 6c. No two flows of the same kind with the same source+target. */
    const pairSeen = new Map(); // key: `${kind}:${source}->${target}` -> flow id
    allFlows.forEach(flow => {
        const key = `${flow._kind}:${flow.source}->${flow.target}`;
        if (pairSeen.has(key)) {
            errors.push({
                rule: "DUPLICATE_FLOW_EDGE",
                message: `Duplicate ${flow._kind} from ${flow.source} to ${flow.target} (already defined as ${pairSeen.get(key)})`,
                flow: flow.id
            });
        } else {
            pairSeen.set(key, flow.id);
        }
    });

    console.log(`Validation complete: ${errors.length} error(s) found.`);
    return { valid: errors.length === 0, errors };
}

module.exports = { validateBpmnJson };