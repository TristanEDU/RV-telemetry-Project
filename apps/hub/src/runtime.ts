import type { TelemetryDatabase } from './database.js';

const RUNNING_RPM = 400;
const RUNNING_DEBOUNCE_MS = 10_000;
const STOPPED_RPM = 50;
const STOPPED_DEBOUNCE_MS = 60_000;

export function processRpm(database: TelemetryDatabase, rpm: number, observedAt: string): void {
  const timestamp = Date.parse(observedAt);
  const state = database.runtimeState();
  if (rpm >= RUNNING_RPM) {
    const candidate = state.runningCandidateAt ?? observedAt;
    if (state.engineState !== 'running' && timestamp - Date.parse(candidate) >= RUNNING_DEBOUNCE_MS) {
      const activeSessionId = database.beginRuntime(candidate);
      database.updateRuntimeState({ engineState: 'running', runningCandidateAt: candidate, stoppedCandidateAt: null, activeSessionId });
      return;
    }
    database.updateRuntimeState({ ...state, runningCandidateAt: candidate, stoppedCandidateAt: null });
    return;
  }

  if (state.engineState === 'running' && rpm <= STOPPED_RPM) {
    const candidate = state.stoppedCandidateAt ?? observedAt;
    if (timestamp - Date.parse(candidate) >= STOPPED_DEBOUNCE_MS && state.activeSessionId !== null) {
      database.endRuntime(state.activeSessionId, candidate);
      database.updateRuntimeState({ engineState: 'stopped', runningCandidateAt: null, stoppedCandidateAt: null, activeSessionId: null });
      return;
    }
    database.updateRuntimeState({ ...state, stoppedCandidateAt: candidate });
    return;
  }

  database.updateRuntimeState({ ...state, runningCandidateAt: null, stoppedCandidateAt: null });
}
