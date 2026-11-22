export function Seal({ className = '' }: { className?: string }) {
  return <img src="/logo.svg" alt="" draggable={false} className={`seal ${className}`.trim()} />;
}
