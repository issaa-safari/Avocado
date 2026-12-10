export const metadata = { title: "Offline" };

export default function Offline() {
  return (
    <main className="mx-auto flex max-w-sm flex-1 flex-col justify-center px-4 py-10 text-center">
      <h1 className="text-xl font-bold">No network</h1>
      <p className="mt-2 text-slate-600">You are offline. Check your data or Wi-Fi and try again.</p>
      {/* Full page reload on purpose: the client router may not be loaded when offline. */}
      {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
      <a href="/" className="btn-primary mt-6">
        Try again
      </a>
    </main>
  );
}
