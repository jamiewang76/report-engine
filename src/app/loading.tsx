/**
 * Shown at once while the next page is built on the server (in-app navigation from the header), so a click never
 * looks ignored. A thin bar at the top, like most apps.
 */
export default function Loading() {
  return (
    <div role="status" aria-label="Loading" style={{ position: "fixed", top: 0, left: 0, right: 0, height: 3, overflow: "hidden", zIndex: 100 }}>
      <style>{`@keyframes re-load { 0% { transform: translateX(-100%) } 100% { transform: translateX(250%) } }`}</style>
      <div style={{ width: "40%", height: "100%", background: "#1f4fd1", animation: "re-load 1s ease-in-out infinite" }} />
    </div>
  );
}
