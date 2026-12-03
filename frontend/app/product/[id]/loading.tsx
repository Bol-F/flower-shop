export default function LoadingProduct() {
  return (
    <main className="mx-auto max-w-7xl px-5 py-10" aria-busy="true">
      <p role="status" className="text-stone">
        Loading bouquet details…
      </p>
      <div aria-hidden="true" className="mt-5 aspect-[4/3] max-w-xl animate-pulse bg-herowash" />
    </main>
  );
}
