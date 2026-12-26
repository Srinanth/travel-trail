import { useCallback, useState } from 'react';
import { StudioView } from './components/StudioView';
import { UploadScreen } from './components/UploadScreen';
import { createDemoTimeline } from './lib/demo';
import { loadOfflineGazetteer } from './lib/geocoder';
import { parseTimelineJson } from './lib/parser';
import type { ParsedTimeline } from './types';

export default function App() {
  const [timeline, setTimeline] = useState<ParsedTimeline | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleFileSelected = useCallback(async (file: File) => {
    setError(null);
    setLoading(true);
    try {
      const [text] = await Promise.all([file.text(), loadOfflineGazetteer()]);
      const parsed = parseTimelineJson(text, file.name);
      if (parsed.trips.length === 0) {
        throw new Error(
          'No valid trips or GPS paths were found in this file. Make sure it contains recorded location history.'
        );
      }
      setTimeline(parsed);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Could not read this JSON file. Please verify it is a valid Google Maps Timeline export.'
      );
    } finally {
      setLoading(false);
    }
  }, []);

  const handleLoadDemo = useCallback(() => {
    setError(null);
    setTimeline(createDemoTimeline());
  }, []);

  const handleUpdateTrip = useCallback(
    (
      tripId: string,
      patch: {
        label?: string;
        startName?: string;
        endName?: string;
        color?: string;
        enabled?: boolean;
      }
    ) => {
      setTimeline((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          trips: prev.trips.map((t) => (t.id === tripId ? { ...t, ...patch } : t)),
        };
      });
    },
    []
  );

  const handleBulkEnable = useCallback((ids: string[], enabled: boolean) => {
    const idSet = new Set(ids);
    setTimeline((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        trips: prev.trips.map((t) => (idSet.has(t.id) ? { ...t, enabled } : t)),
      };
    });
  }, []);

  const handleClearData = useCallback(() => {
    setTimeline(null);
    setError(null);
  }, []);

  if (!timeline) {
    return (
      <UploadScreen
        onFileSelected={handleFileSelected}
        onLoadDemo={handleLoadDemo}
        loading={loading}
        error={error}
      />
    );
  }

  return (
    <StudioView
      timeline={timeline}
      onUpdateTrip={handleUpdateTrip}
      onBulkEnable={handleBulkEnable}
      onClearData={handleClearData}
    />
  );
}
