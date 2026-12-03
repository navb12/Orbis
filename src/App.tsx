import { useCallback, useRef, useState } from 'react';
import { CountryPanel } from './components/CountryPanel';
import { EarthCanvas, type CountryRecord, type GlobeHandle } from './globe';

export function App() {
  const globeRef = useRef<GlobeHandle>(null);
  const [selectedCountry, setSelectedCountry] = useState<CountryRecord | null>(null);

  const handleCountrySelect = useCallback((country: CountryRecord) => {
    setSelectedCountry(country);
  }, []);

  const handleBackToGlobe = useCallback(() => {
    setSelectedCountry(null);
  }, []);

  return (
    <main className="orbis-root">
      <EarthCanvas
        ref={globeRef}
        selectedCountry={selectedCountry}
        onCountrySelect={handleCountrySelect}
        onClearSelection={handleBackToGlobe}
      />

      {selectedCountry && (
        <button
          type="button"
          className="orbis-floating-back-btn"
          onClick={handleBackToGlobe}
          aria-label="Back to full globe view"
        >
          ← Back to globe <span className="orbis-esc-hint">Esc</span>
        </button>
      )}

      <CountryPanel country={selectedCountry} onClose={handleBackToGlobe} />
    </main>
  );
}

export default App;
