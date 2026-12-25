export interface TranscriptTurn { key: string; prompt: string; answer: string; at: string }
export function readTurns(jsonl: string): TranscriptTurn[];
