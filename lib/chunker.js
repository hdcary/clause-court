'use strict';

const MIN_CLAUSE_CHARS = 45;
const MAX_CLAUSE_CHARS = 180;

function splitLongSentence(sentence) {
  if (sentence.length <= MAX_CLAUSE_CHARS) return [sentence];
  const parts = sentence.split(/(?<=[，,])/);
  const out = [];
  let buffer = '';
  for (const part of parts) {
    if (buffer && buffer.length + part.length > MAX_CLAUSE_CHARS) {
      out.push(buffer);
      buffer = part;
    } else {
      buffer += part;
    }
  }
  if (buffer) out.push(buffer);
  return out;
}

function sentencePieces(content) {
  const pieces = [];
  for (const line of String(content || '').split(/\n+/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const sentences = trimmed.split(/(?<=[。！？!?；;])/);
    for (const sentence of sentences) {
      const s = sentence.trim();
      if (!s || s.length < 4) continue;
      pieces.push(...splitLongSentence(s));
    }
  }
  return pieces;
}

function mergeClauses(pieces) {
  const merged = [];
  let buffer = '';
  for (const piece of pieces) {
    if (!buffer) {
      buffer = piece;
      continue;
    }
    const joint = buffer + piece;
    if (buffer.length < MIN_CLAUSE_CHARS && joint.length <= MAX_CLAUSE_CHARS) {
      buffer = joint;
    } else {
      merged.push(buffer);
      buffer = piece;
    }
  }
  if (buffer) merged.push(buffer);
  if (merged.length > 1) {
    const last = merged[merged.length - 1];
    const prev = merged[merged.length - 2];
    if (last.length < MIN_CLAUSE_CHARS && prev.length + last.length <= MAX_CLAUSE_CHARS) {
      merged.splice(merged.length - 2, 2, prev + last);
    }
  }
  return merged;
}

function locate(content, clause, cursor) {
  const at = content.indexOf(clause, cursor);
  if (at >= 0) return at;
  const fallback = content.indexOf(clause.slice(0, Math.min(12, clause.length)), cursor);
  return fallback >= 0 ? fallback : cursor;
}

function tokenCount(text) {
  const cjk = (text.match(/[\u4e00-\u9fff]/g) || []).length;
  const words = (text.match(/[A-Za-z0-9][A-Za-z0-9._-]*/g) || []).length;
  return cjk + words;
}

function chunkDocument(doc) {
  const content = String(doc.content || '').trim();
  if (!content) return [];
  const clauses = mergeClauses(sentencePieces(content));
  let cursor = 0;
  return clauses.map((clause, index) => {
    const start = locate(content, clause, cursor);
    const end = start + clause.length;
    cursor = end;
    return {
      chunk_id: `${doc.id}-c${String(index + 1).padStart(2, '0')}`,
      doc_id: doc.id,
      clause_index: index + 1,
      clause_total: clauses.length,
      title: doc.title,
      text: clause,
      context: `${doc.title}\n${clause}`,
      char_start: start,
      char_end: end,
      token_count: tokenCount(clause),
      doc_type: doc.doc_type,
      department: doc.department,
      source: doc.source,
      date: doc.date,
      customer: doc.customer ?? null,
      amount: doc.amount ?? null,
      delay_days: doc.delay_days ?? null,
      access_level: doc.access_level,
    };
  });
}

function chunkDocuments(docs) {
  return docs.flatMap(chunkDocument);
}

module.exports = { chunkDocument, chunkDocuments, MIN_CLAUSE_CHARS, MAX_CLAUSE_CHARS };
