export const ConnectionState = Object.freeze({
  DISCONNECTED: 'DISCONNECTED',
  INITIALIZING: 'INITIALIZING',
  CONNECTING: 'CONNECTING',
  WAITING_FOR_PAIRING: 'WAITING_FOR_PAIRING',
  CONNECTED: 'CONNECTED',
  RECONNECTING: 'RECONNECTING',
  LOGGING_OUT: 'LOGGING_OUT',
  FAILED: 'FAILED'
});

const ALLOWED = {
  [ConnectionState.DISCONNECTED]: [
    ConnectionState.INITIALIZING,
    ConnectionState.LOGGING_OUT
  ],
  [ConnectionState.INITIALIZING]: [
    ConnectionState.CONNECTING,
    ConnectionState.FAILED,
    ConnectionState.DISCONNECTED,
    ConnectionState.LOGGING_OUT
  ],
  [ConnectionState.CONNECTING]: [
    ConnectionState.WAITING_FOR_PAIRING,
    ConnectionState.CONNECTED,
    ConnectionState.RECONNECTING,
    ConnectionState.FAILED,
    ConnectionState.DISCONNECTED,
    ConnectionState.LOGGING_OUT
  ],
  [ConnectionState.WAITING_FOR_PAIRING]: [
    ConnectionState.CONNECTED,
    ConnectionState.FAILED,
    ConnectionState.DISCONNECTED,
    ConnectionState.LOGGING_OUT,
    ConnectionState.CONNECTING
  ],
  [ConnectionState.CONNECTED]: [
    ConnectionState.RECONNECTING,
    ConnectionState.DISCONNECTED,
    ConnectionState.LOGGING_OUT,
    ConnectionState.FAILED
  ],
  [ConnectionState.RECONNECTING]: [
    ConnectionState.CONNECTING,
    ConnectionState.CONNECTED,
    ConnectionState.FAILED,
    ConnectionState.DISCONNECTED,
    ConnectionState.LOGGING_OUT
  ],
  [ConnectionState.LOGGING_OUT]: [
    ConnectionState.DISCONNECTED,
    ConnectionState.FAILED
  ],
  [ConnectionState.FAILED]: [
    ConnectionState.INITIALIZING,
    ConnectionState.DISCONNECTED,
    ConnectionState.LOGGING_OUT
  ]
};

export function canTransition(from, to) {
  if (from === to) return true;
  return (ALLOWED[from] || []).includes(to);
}

export function assertTransition(from, to) {
  if (!canTransition(from, to)) {
    const err = new Error(`Illegal connection state transition: ${from} -> ${to}`);
    err.code = 'ILLEGAL_STATE_TRANSITION';
    throw err;
  }
}

export const PUBLIC_STATES = new Set(Object.values(ConnectionState));
