# bpmn-svg-service

Converts a custom JSON process-model format (BPMN-like: pools, lanes, nodes,
sequence flows, message flows, data objects/stores, data associations) into
a rendered diagram, returned as **SVG** or **JPEG**.

The service builds BPMN 2.0 XML from your JSON, lays it out, renders it in a
real headless Chromium instance using [bpmn-js](https://bpmn.io) (the same
renderer bpmn.io itself uses), and returns the resulting image.

The pipeline is split into three stages — **validate → build XML → render**
— and each HTTP endpoint only runs the stages it actually needs (see
[API Endpoints](#api-endpoints) below).

---

## Requirements

- **Node.js `10.x.x`**
- npm (bundled with Node)

> ⚠️ Note: Node 10 reached end-of-life a while back. If this is intentional
> (e.g. to match an existing deployment environment), that's fine — just be
> aware some dependencies (Puppeteer, Sharp) may require a newer Node
> version to install cleanly. If `10.x.x` was a typo for a later LTS
> version, update this section accordingly.

---

## Installation

```bash
npm install
```

By default this also downloads a bundled Chromium binary for Puppeteer to
use. If you want to skip that download and use an existing Chrome/Chromium
install on the system instead, see [Using a system Chrome](#using-a-system-chrome-optional) below.

---

## Configuration (environment variables)

| Variable | Required | Default | Description |
|---|---|---|---|
| `PORT` | No | `4000` | Port the HTTP server listens on. |
| `HOST` | No | `127.0.0.1` | Host/interface the server binds to. |
| `BPMN_SVG_MAX_PAGES` | No | `4` | Max number of concurrent Chromium tabs (pages) used to render diagrams in parallel. Chrome setting. |
| `BPMN_SVG_CHROME_PATH` | No | `/opt/google/chrome/google-chrome` | Path to a system Chrome/Chromium executable. Chrome setting. |

### Using a system Chrome (optional)

If you don't want Puppeteer to download its own Chromium (e.g. to save
install time/disk space, or to reuse an existing Chrome install in a
container image), skip the download at install time and point the service
at your system Chrome via `BPMN_SVG_CHROME_PATH`:

```bash
# Skip Puppeteer's Chromium download during npm install
PUPPETEER_SKIP_DOWNLOAD=true npm install

# Tell the service which Chrome binary to launch instead
export BPMN_SVG_CHROME_PATH=/opt/google/chrome/google-chrome
```

If `BPMN_SVG_CHROME_PATH` is not set, the service falls back to whatever
Chromium Puppeteer installed for itself.

---

## Running

```bash
npm run start
```

On startup the service warms up the headless browser (so the first real
request isn't slow) and then starts listening:

```
bpmn-svg-service listening on 0.0.0.0:4000
```

---

## API Endpoints

### `GET /health`

Simple liveness/readiness check.

**Response `200`:**
```json
{
  "ok": true,
  "browserConnected": true
}
```

---

### `POST /validate`

Validates a JSON process model **only** — no XML generation, no browser
involved at all. Cheapest of the three endpoints; use this when you just
want to check a model before doing anything with it (e.g. live validation
in an editor UI).

**Body:** JSON process model (`application/json`), same shape as `/convert`.

**Success `200`:**
```json
{ "valid": true }
```

**Failure `400`:**
```json
{
  "valid": false,
  "errors": [
    { "rule": "MISSING_START_EVENT", "message": "Start event is required", "path": "nodes" }
  ]
}
```

---

### `POST /convert`

Validates, builds XML, and renders a JSON process model into an image.

**Query parameters:**

| Param | Values | Default | Description |
|---|---|---|---|
| `format` | `svg`, `jpeg`, `jpg` | `svg` | Output image format. |

**Body:** JSON process model (`application/json`), shape:

```json
{
  "pools": [ ... ],
  "lanes": [ ... ],
  "nodes": [ ... ],
  "sequenceFlows": [ ... ],
  "messageFlows": [ ... ],
  "dataObjects": [ ... ],
  "dataStores": [ ... ],
  "dataAssociations": [ ... ]
}
```

**Success:**
- `200`, `Content-Type: image/svg+xml` — raw SVG markup (when `format=svg`)
- `200`, `Content-Type: image/jpeg` — JPEG binary (when `format=jpeg`/`jpg`)

**Failure:**

| Status | Cause |
|---|---|
| `400` | Malformed request (bad `format`, non-object body) or the JSON model failed validation. |
| `422` | The model was valid but bpmn-js failed to render the resulting diagram. |
| `500` | Unexpected server error. |

Error body shape:
```json
{
  "error": "human-readable message",
  "errors": [
    { "rule": "INVALID_MESSAGE_FLOW_TARGET", "message": "Target pool_procode not found", "flow": "mf1" }
  ]
}
```
(`errors` is only present for model-validation failures.)

**Example:**
```bash
curl -X POST "http://localhost:4000/convert?format=jpeg" \
  -H "Content-Type: application/json" \
  --data @model.json \
  --output diagram.jpg
```

---

### `POST /find`

Given a JSON process model and a rectangular selection area (in rendered
diagram coordinates), returns the subset of the original JSON model whose
elements fall inside — or, for connectors, pass through — that rectangle.
Useful for "select a region on the canvas → get back just those elements"
workflows.

> This endpoint only needs the intermediate BPMN XML (for shape/edge
> geometry) — it never renders an actual image, so it skips the
> Puppeteer/Chromium step entirely and stays fast even under load.

**Query parameters:**

| Param | Required | Format | Description |
|---|---|---|---|
| `startPoint` | Yes | `x,y` (numbers) | One corner of the selection rectangle. |
| `endPoint` | Yes | `x,y` (numbers) | Opposite corner of the selection rectangle. |

**Body:** same JSON process model shape as `/convert`.

**Success `200`:** JSON object with the same top-level shape as the input
model (`pools`, `lanes`, `nodes`, `sequenceFlows`, `messageFlows`,
`dataObjects`, `dataStores`, `dataAssociations`), containing only the ids of
elements found inside the selection box.

**Failure:**

| Status | Cause |
|---|---|
| `400` | Missing/invalid `startPoint`/`endPoint`, or non-object body, or the model failed validation. |
| `500` | Unexpected server error. |

**Example:**
```bash
curl -X POST "http://localhost:4000/find?startPoint=100,100&endPoint=500,400" \
  -H "Content-Type: application/json" \
  --data @model.json
```

---

## Model Validation

`/validate`, `/convert`, and `/find` all validate the JSON model before
doing anything else — `/validate` stops there, `/convert` and `/find` go on
to build XML (and, for `/convert`, render an image) only if validation
passes.

Validation rules fall into two groups:

**Structural rules** — exactly one pool, at least one lane, every node
referencing a real lane and an allowed node type, every flow
(sequence/message/data association) referencing real node ids, no
duplicate node/flow ids, and no duplicate flows sharing the same
source/target.

**Flow-reachability rules** — run over the `sequenceFlows` graph only
(`dataAssociations`/`messageFlows` aren't control flow):

| Rule | Meaning |
|---|---|
| `UNREACHABLE_FROM_START` | Node can't be reached by following sequence flows forward from any start event. |
| `CANNOT_REACH_END` | Node can't reach any end event by following sequence flows forward. |
| `START_EVENT_NO_OUTGOING` | A start event has no outgoing sequence flow — it's a dead end. |
| `END_EVENT_NO_INCOMING` | An end event has no incoming sequence flow — nothing can ever reach it. |

(`boundaryEvent` nodes are exempt from `UNREACHABLE_FROM_START`, since they
attach to an activity's boundary rather than via an incoming sequence flow.)

Validation failures return `400` with a structured `errors` array (see
`/convert` above) describing exactly what's wrong.