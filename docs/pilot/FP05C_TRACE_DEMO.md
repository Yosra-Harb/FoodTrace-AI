# FP-05C — Synthetic risk and trace integration
Runs the accepted FP05A risk pipeline and FP05B projection on explicitly fictional in-memory graph fixtures. The output preserves original unavailable operational capabilities, and adds a separate traceDemo object. Candidate batches are recorded synthetic links, not verified exposure, contamination or safety decisions. Counts of distribution records are not quantities. No real factory data, HTTP endpoints, data-sharing authorizations or database connections are used.
Run with `node_modules/.bin/tsx server/pilot/exportFederationTraceDemo.ts <new-output-path>`.
The frontend may display traceDemo only under the DEMONSTRATION label. Do not use as live API fallback.
