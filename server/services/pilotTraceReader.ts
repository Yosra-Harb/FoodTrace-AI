import type { TraceabilityQueryService } from './traceabilityQueryService';
import type { PilotTraceReader } from './pilotTraceReview';
/** Internal adapter. Supply a service bound to an authorized consistent read transaction. */
export function createPilotTraceReader(service: Pick<TraceabilityQueryService,'getForwardTraceability'>):PilotTraceReader {
  return (tenantId,materialLotId)=>service.getForwardTraceability(tenantId,materialLotId);
}
