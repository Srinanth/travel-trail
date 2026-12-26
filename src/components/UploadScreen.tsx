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
          <img className="brand-icon" src="/icon.svg" alt="Trailback" />
          <span className="brand-name">Trailback</span>
        </div>
        <div className="topbar-right">
          <span className="privacy-badge">
            <ShieldCheck size={14} />
            <span className="privacy-text">Stays on your device</span>
          </span>
        </div>
      </header>

      <main className="landing-main">
        <div className="landing-copy">
          <h1 className="landing-title">
            Animate your <em>Google Maps</em> history
          </h1>
          <p className="landing-lead">
            Upload your exported <code>Timeline.json</code> to make a 9:16 map video with start and
            stop labels, a distance counter, and colors for each trip. No account needed.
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
              Try demo
            </button>
          </div>

          <div className="landing-notes">
            <div className="note-block">
              <h3>Android</h3>
              <ol>
                <li>Settings → Location</li>
                <li>Location services → Timeline</li>
                <li>Export Timeline data</li>
              </ol>
            </div>
            <div className="note-block">
              <h3>iPhone</h3>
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
              {loading ? 'Reading file…' : 'Drop Timeline.json'}
            </div>
            <div className="dropzone-sub">
              Works with Android, iPhone, and Google Takeout exports.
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
              Your file stays in this browser and isn&apos;t uploaded anywhere. Your Home and Work
              streets are hidden automatically.
            </span>
          </div>
        </div>
      </main>

      <footer className="landing-footer">
        Map tiles by OpenStreetMap · City names by GeoNames (CC BY 4.0)
      </footer>
    </div>
  );
}
