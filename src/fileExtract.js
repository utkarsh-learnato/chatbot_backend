/**
 * Extract plain text from an uploaded file buffer, by type.
 * Used by POST /api/upload so the agent can ground content in real documents.
 */
import path from 'path';
import { PDFParse } from 'pdf-parse';   // v2 API: new PDFParse({ data }).getText()
import xlsx from 'xlsx';
import mammoth from 'mammoth';

const TEXT_EXT = new Set(['.csv', '.txt', '.json', '.md', '.tsv', '.log', '.text']);

/**
 * @param {string} filename  original filename (used for extension dispatch)
 * @param {string} mimetype  browser-provided mime type (fallback signal)
 * @param {Buffer} buffer    raw file bytes
 * @returns {Promise<string>} extracted text (throws { code:'UNSUPPORTED_TYPE' } if unknown)
 */
export async function extractText(filename, mimetype, buffer) {
  const ext = path.extname(filename || '').toLowerCase();

  if (ext === '.pdf' || mimetype === 'application/pdf') {
    const parser = new PDFParse({ data: buffer });
    const res = await parser.getText();
    return (res.text || '').trim();
  }

  if (ext === '.xlsx' || ext === '.xls' || (mimetype || '').includes('spreadsheet') || (mimetype || '').includes('excel')) {
    const wb = xlsx.read(buffer, { type: 'buffer' });
    return wb.SheetNames
      .map((name) => xlsx.utils.sheet_to_csv(wb.Sheets[name]))
      .join('\n')
      .trim();
  }

  if (ext === '.docx' || (mimetype || '').includes('wordprocessingml')) {
    const res = await mammoth.extractRawText({ buffer });
    return (res.value || '').trim();
  }

  if (TEXT_EXT.has(ext) || (mimetype || '').startsWith('text/') || mimetype === 'application/json') {
    return buffer.toString('utf8').trim();
  }

  const err = new Error(`Unsupported file type: ${ext || mimetype || 'unknown'}. Supported: PDF, Excel, Word, CSV, TXT, JSON, MD.`);
  err.code = 'UNSUPPORTED_TYPE';
  throw err;
}
