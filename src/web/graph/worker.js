import { layoutGraph } from "./layout.js";

// One calculation per worker. Returning the entire object graph preserves
// the shared references between cards and their incoming edges.
self.onmessage = ({ data }) => self.postMessage(layoutGraph(data));
