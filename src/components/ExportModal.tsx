import { CheckCircle2, Download, Loader2, X } from 'lucide-react';
import type { ExportProgress, ExportResult } from '../lib/recorder';

interface ExportModalProps {
  open: boolean;
  progress: ExportProgress | null;
  result: ExportResult | null;
  error: string | null;
  fileName: string;
  onCancel: () => void;
  onClose: () => void;
}

export function ExportModal({
  open,
  progress,
  result,
  error,
  fileName,
  onCancel,
  onClose,
}: ExportModalProps) {
  if (!open) return null;

  const pct = progress ? Math.round(progress.progress * 100) : 0;

  return (
    <div className="modal-backdrop">
      <div className="modal-card">
        <div className="modal-title">
          <span>{result ? 'Video ready' : error ? 'Export failed' : 'Exporting video'}</span>
          {(result || error) && (
            <button className="icon-btn" onClick={onClose} aria-label="Close">
              <X size={16} />
            </button>
          )}
        </div>

        {error && (
          <>
            <p style={{ color: 'var(--danger)', fontSize: '0.86rem', lineHeight: 1.5 }}>{error}</p>
            <div className="modal-actions">
              <button className="btn btn-outline" onClick={onClose}>
                Close
              </button>
            </div>
          </>
        )}

        {!error && !result && progress && (
          <>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: '0.85rem' }}>
              <Loader2 size={16} style={{ animation: 'spin 1s linear infinite', flexShrink: 0 }} />
              <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {progress.label}
              </span>
              <span
                style={{
                  marginLeft: 'auto',
                  fontFamily: 'var(--font-mono)',
                  color: 'var(--text-secondary)',
                  flexShrink: 0,
                }}
              >
                {pct}%
              </span>
            </div>
            <div className="progress-bar-outer">
              <div className="progress-bar-inner" style={{ width: `${pct}%` }} />
            </div>
            <p style={{ fontSize: '0.78rem', color: 'var(--text-muted)', lineHeight: 1.5 }}>
              Exported in your browser. Nothing is uploaded.
            </p>
            <div className="modal-actions">
              <button className="btn btn-outline btn-sm" onClick={onCancel}>
                Cancel
              </button>
            </div>
          </>
        )}

        {!error && result && (
          <>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 7,
                color: 'var(--sage)',
                fontSize: '0.84rem',
                fontWeight: 600,
              }}
            >
              <CheckCircle2 size={16} />
              {result.extension.toUpperCase()} · {(result.blob.size / 1024 / 1024).toFixed(1)} MB
            </div>
            <video className="export-preview-video" src={result.url} controls playsInline />
            <p style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', lineHeight: 1.45 }}>
              Check your stops and make sure Home &amp; Work are hidden before posting.
            </p>
            <div className="modal-actions">
              <button className="btn btn-outline" onClick={onClose}>
                Close
              </button>
              <a
                className="btn btn-primary"
                href={result.url}
                download={`${fileName}.${result.extension}`}
                style={{ textDecoration: 'none' }}
              >
                <Download size={15} />
                Download
              </a>
            </div>
          </>
        )}
      </div>
      <style>{`@keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }`}</style>
    </div>
  );
}
