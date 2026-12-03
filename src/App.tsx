import { EarthCanvas } from './globe';

export function App() {
  return (
    <main
      style={{
        width: '100vw',
        height: '100dvh',
        backgroundColor: '#000000',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        overflow: 'hidden',
      }}
    >
      <EarthCanvas />
    </main>
  );
}

export default App;
