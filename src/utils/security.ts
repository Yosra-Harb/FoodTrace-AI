import { MAX_BACKUP_IMPORT_BYTES } from '../config/constants';

/**
 * Protects CSV cells against spreadsheet formula injection (=, +, -, @, tab, CR)
 * and safely quotes RFC 4180 CSV values.
 */
export function escapeCsvCell(rawValue: unknown): string {
  if (rawValue === null || rawValue === undefined) {
    return '""';
  }
  let text = String(rawValue);
  // Normalize null bytes and control characters
  text = text.replace(/\0/g, '');
  if (/^[=+\-@\t\r]/.test(text)) {
    text = `'${text}`;
  }
  const escaped = text.replace(/"/g, '""');
  return `"${escaped}"`;
}

export function buildCsvDocument(headers: string[], rows: unknown[][]): string {
  const headerLine = headers.map((h) => escapeCsvCell(h)).join(',');
  const dataLines = rows.map((row) => row.map((cell) => escapeCsvCell(cell)).join(','));
  // Prefix UTF-8 BOM so Excel opens Arabic CSV cleanly
  return `\uFEFF${[headerLine, ...dataLines].join('\r\n')}`;
}

export function triggerTextDownload(content: string, filename: string, mimeType: string): void {
  const safeName = filename.replace(/[^a-zA-Z0-9._-]/g, '_');
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = safeName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Strips potentially unsafe control characters and trims strings.
 * React text bindings already escape HTML entities safely.
 */
export function sanitizeInputText(input: string): string {
  return input.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
}

/**
 * Validates external URLs to allow only http: or https: protocols,
 * blocking javascript:, data:, vbscript:, etc.
 */
export function isSafeHttpUrl(url: string | null | undefined): boolean {
  if (!url || !url.trim()) {
    return false;
  }
  try {
    const parsed = new URL(url.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Validates image or media sources: allows only root-relative local asset paths
 * (without `..` traversal, `//` protocol-relative URLs, or backslashes) or safe http(s) URLs.
 */
export function isSafeAssetPathOrUrl(value: string | null | undefined): boolean {
  if (!value) return false;
  const trimmed = value.trim();
  if (!trimmed || /[\u0000-\u001F\u007F\\]/.test(trimmed)) {
    return false;
  }
  if (trimmed.startsWith('/')) {
    if (trimmed.startsWith('//')) return false;
    const segments = trimmed.split('/');
    if (segments.some((seg) => seg === '..')) return false;
    return true;
  }
  return isSafeHttpUrl(trimmed);
}

export function validateBackupFileMetadata(file: File): { valid: boolean; error?: string } {
  const isJsonExt = file.name.toLowerCase().endsWith('.json');
  const isJsonMime =
    file.type === '' ||
    file.type === 'application/json' ||
    file.type === 'text/json';

  if (!isJsonExt || !isJsonMime) {
    return {
      valid: false,
      error: 'نوع الملف غير مدعوم. يُسمح فقط بملفات النسخ الاحتياطي بصيغة JSON.',
    };
  }
  if (file.size === 0) {
    return {
      valid: false,
      error: 'الملف المحدد فارغ.',
    };
  }
  if (file.size > MAX_BACKUP_IMPORT_BYTES) {
    return {
      valid: false,
      error: 'حجم الملف يتجاوز الحد الأقصى المسموح به (5 ميجابايت).',
    };
  }
  return { valid: true };
}
