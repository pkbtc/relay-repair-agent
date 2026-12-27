// Paste into mongosh after selecting the relay database.
db.calls
  .find({ 'decision.handoff': true }, { customer: 1, 'decision.reason': 1, 'decision.priority': 1 })
  .sort({ createdAt: -1 })
