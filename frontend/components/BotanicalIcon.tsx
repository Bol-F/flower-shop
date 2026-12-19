/** Florist's line drawings. The adjacent category label supplies the accessible name. */
function illustration(id: string) {
  switch (id) {
    case "brand":
      return (
        <>
          <path d="M20 32C12 24 10 14 20 3c10 11 8 21 0 29Z" />
          <path d="M14 15Q10 11 4 10q0 18 16 22Q36 28 36 10q-6 1-10 5M20 15v22" />
          <path d="M20 32Q8 35 2 24q3 0 6 1m12 7q12 3 18-8-3 0-6 1" />
        </>
      );
    case "all":
      return (
        <>
          <path d="M16 30 4 18l10 2 10 10-3 7h-3l-2-7Zm8 0 12-12-10 2-6 6M15 30h10" />
          <path d="M9 19Q3 16 4 8q7 2 9 8M30 19q7-4 6-12-7 2-9 9M20 22v-7" />
          <path d="M20 6c4-6 10 0 5 4 4 5-3 8-5 4-3 5-9 0-5-4-5-4 1-10 5-4Zm0 4v.4" />
        </>
      );
    case "roses":
      return (
        <>
          <path d="M13 36q8-6 9-15M18 31Q8 32 5 23q9-1 13 8Zm2-4q5-8 15-6-4 8-15 6Z" />
          <path d="M10 10q2-6 9-5 7-5 12 3 5 2 1 8-4 8-13 4-10-2-9-10Z" />
          <path d="M10 10q12 1 14 10M16 11c-3-6 15-6 10 0q-3 3-6-1m2 5q3-3 10-4m-18 6q2-2 5-3" />
        </>
      );
    case "lilies":
      return (
        <>
          <path d="M19 16Q10 13 12 3q8 3 9 11 4-9 14-9-1 8-11 12 10-2 13 6-9 4-15-2 3 8-3 13-6-7-2-14-8 6-14 1 4-5 12-4Q7 16 4 9q6-1 10 2" />
          <path d="M20 18l-3-7m3 7 5-7m-5 7 8-2m-6 12q4 4 12 8" />
        </>
      );
    case "tulips":
      return (
        <>
          <path d="M18 20q-11-1-8-16 8 4 10 9 3-5 10-7-1 15-12 14ZM15 7l5-5 5 6m-5 5-2 7q-1 8 4 17" />
          <path d="M21 35Q9 33 5 16q9 4 13 15m3 2q2-11 14-16-2 12-14 16Z" />
        </>
      );
    case "sunflowers":
      return (
        <>
          <path d="M18 11a6 6 0 1 0 0 12 6 6 0 1 0 0-12Z" />
          {Array.from({ length: 12 }, (_, index) => (
            <path key={index} transform={`rotate(${index * 30} 18 17)`} d="M16 9q0-4 2-7 2 3 2 7" />
          ))}
          <path d="M27 27q3 4 4 10m-3-8q1-6 9-7-1 6-9 7Zm1 5q-5-3-11 1 6 3 11-1Z" />
        </>
      );
    case "baskets":
      return (
        <path d="M4 19h32l-6 15H10Zm5 0c0-20 22-20 22 0M7 26h26m-20-7 3 15m11-15-3 15m-4-15v15M11 15l6 4q-3-11 3-6 6-5 3 6l6-4" />
      );
    case "box":
    case "flower-boxes":
      return (
        <>
          <path d="M6 17q14 5 28 0l-2 16q-12 5-24 0Zm1 5q13 5 26 0M17 25v10m6 0V25" />
          <path d="M8 17Q3 14 4 8q6 0 9 5m14 0q3-5 9-5 1 6-4 9M14 17c-6-6 0-11 3-10 0-5 9-4 9 2 6 1 4 6 0 8m-11-6q7 1 8 7m-2-4 5-5" />
        </>
      );
    case "birthday":
      return (
        <path d="M4 34h32M7 34V20q0-3 3-3h20q3 0 3 3v14M7 23q3 6 7 0 3 6 6 0 3 6 6 0 4 6 7 0M13 17v-6m14 6v-6m-7 6v-5m0-2q-4-2 0-7 4 5 0 7Z" />
      );
    case "mono":
      return (
        <path d="M17 36q4-8 3-19m0 12-10-10m10 9 10-9M20 17c-7-3-6-10-6-11l6 3 6-3q0 9-6 11ZM10 19q-6 0-7-8l5 2 4-3q2 5-2 9Zm20 0q6 0 7-8l-5 2-4-3q-2 5 2 9ZM14 30l12-1m-4 2 3 5" />
      );
    case "gifts":
    case "premium-gifts":
      return (
        <>
          <path d="M4 14h32v6H4Zm3 6v15h26V20M17 14v21m6-21v21" />
          <path d="M20 14C2 13 5 1 12 5q5 3 8 9c18-1 15-13 8-9-5 3-8 9-8 9Zm-3 6-6 7m12-7 6 7" />
        </>
      );
    case "wedding":
    case "wedding-flowers":
      return (
        <>
          <path d="M6 19C1 14 5 9 10 10q0-6 6-5 5-5 10 1 6-1 6 5 8 3 2 9l-11 4h-6Z" />
          <path d="M10 17q1-5 6-4 2-6 7-2 5-1 6 5m-7-1-2 3-3-3M17 24l2 12h3l1-12" />
          <path d="M20 24Q7 18 8 27q3 3 12-3 12-6 12 3-3 3-12-3Zm-4 3q-2 6-8 7m16-7q2 6 8 7" />
        </>
      );
    case "romantic":
      return <path d="M20 35C-9 15 6-3 20 11 34-3 49 15 20 35ZM11 18q0-5 4-5" />;
    case "balloons":
      return <path d="M20 26C7 21 7 4 20 4s13 17 0 22l3 3h-6l3-3Zm0 3q5 4 0 8M14 13q1-4 4-4" />;
    default:
      return (
        <path d="M11 36Q20 23 21 9m-1 8Q12 9 23 3q5 9-3 14Zm-3 9Q5 23 6 11q10 4 11 15Zm1-4q5-10 16-10-3 11-16 10Zm-4 9q9-7 17-3-8 8-17 3Z" />
      );
  }
}

export default function BotanicalIcon({ id, className }: { id: string; className?: string }) {
  return (
    <svg
      viewBox="0 0 40 40"
      aria-hidden="true"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {illustration(id)}
    </svg>
  );
}
