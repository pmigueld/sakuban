/** Connected Miller-column cards and their agent. Decorative beside the app name or heading. */
export function Seal({ className = '' }: { className?: string }) {
  return <img src="/logo.svg" alt="" draggable={false} className={`seal ${className}`.trim()} />;
}
