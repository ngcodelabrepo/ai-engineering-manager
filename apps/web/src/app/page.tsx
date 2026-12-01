import { describeAutonomyModes } from "../lib/autonomy";

export default function HomePage() {
  return (
    <main style={{ fontFamily: "system-ui, sans-serif", padding: 32 }}>
      <h1>AI Engineering Manager</h1>
      <p>Platform shell. Login and the project workspace arrive in M0-4 and M0-8.</p>
      <p>Autonomy modes: {describeAutonomyModes()}</p>
    </main>
  );
}
