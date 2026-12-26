import { useRef, useState } from 'react';
import { AlertCircle, Lock, Play, ShieldCheck, Upload } from 'lucide-react';

interface UploadScreenProps {
  onFileSelected: (file: File) => void;
  onLoadDemo: () => void;
  loading: boolean;
  error: string | null;
}

export function UploadScreen({
  onFileSelected,
  onLoadDemo,
  loading,
  error,
}: UploadScreenProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) onFileSelected(file);
  };

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) onFileSelected(file);
    e.target.value = '';
  };

  return (
    <div className="landing">
      <header className="topbar">
        <div className="brand">
          <img className="brand-icon" src="/icon.svg" alt="Trailback icon" />
          <div className="brand-wordmark">
            <span className="brand-name">Trailback</span>
            <span className="brand-tagline">Timeline Atlas Studio</span>
          </div>
        </div>
        <div className="topbar-right">
          <span className="privacy-badge">
            <ShieldCheck size={14} />
            Runs entirely on your device
          </span>
        </div>
      </header>

      <main className="landing-main">
        <div className="landing-copy">
          <span className="eyebrow">OpenStreetMap · Local Browser Export</span>
          <h1 className="landing-title">
            Your year in motion, set like a <em>print atlas</em>
          </h1>
          <p className="landing-lead">
            Turn your exported Google Maps <code>Timeline.json</code> into a clean 9:16 travel reel
            with start and stop labels, a running distance counter, and distinct route colors — no
            accounts, no AI tokens, and zero uploads.
          </p>

          <div className="landing-actions">
            <button
              className="btn btn-primary"
              disabled={loading}
              onClick={() => inputRef.current?.click()}
            >
              <Upload size={15} />
              Upload Timeline.json
            </button>
            <button className="btn btn-outline" disabled={loading} onClick={onLoadDemo}>
              <Play size={14} />
              Preview demo itinerary
            </button>
          </div>

          <div className="landing-notes">
            <div className="note-block">
              <h3>Export on Android</h3>
              <ol>
                <li>Settings → Location</li>
                <li>Location services → Timeline</li>
                <li>Export Timeline data</li>
              </ol>
            </div>
            <div className="note-block">
              <h3>Export on iPhone</h3>
              <ol>
                <li>Google Maps → profile photo</li>
                <li>Settings → Personal content</li>
                <li>Export Timeline data</li>
              </ol>
            </div>
          </div>
        </div>

        <div className="drop-sheet">
          <div
            className={`dropzone ${dragging ? 'dragging' : ''}`}
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={handleDrop}
            onClick={() => inputRef.current?.click()}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') inputRef.current?.click();
            }}
          >
            <input
              ref={inputRef}
              type="file"
              accept=".json,application/json"
              style={{ display: 'none' }}
              onChange={handleChange}
            />
            <div className="dropzone-mark">
              <Upload size={22} />
            </div>
            <div className="dropzone-title">
              {loading ? 'Reading file locally…' : 'Drop Timeline.json here'}
            </div>
            <div className="dropzone-sub">
              Accepts Android &amp; iOS on-device exports or legacy Google Takeout JSON files.
            </div>
          </div>

          {error && (
            <div className="error-banner" role="alert">
              <AlertCircle size={16} style={{ flexShrink: 0, marginTop: 1 }} />
              <div>{error}</div>
            </div>
          )}

          <div className="privacy-foot">
            <Lock size={15} style={{ flexShrink: 0, marginTop: 2, color: '#2e6b52' }} />
            <span>
              Your file stays in browser memory and is never sent to any server. Home &amp; Work
              areas are automatically trimmed before rendering or exporting video.
            </span>
          </div>
        </div>
      </main>

      <footer className="landing-footer">
        Background maps use free OpenStreetMap tiles (© OpenStreetMap contributors). Offline city
        names powered by GeoNames (CC BY 4.0).
      </footer>
    </div>
  );
}
