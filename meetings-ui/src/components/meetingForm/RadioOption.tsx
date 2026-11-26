import { useId } from 'react'

/** One radio of a meeting form: a label, an optional hint tied to the input by `aria-describedby`. */
export function RadioOption<T extends string>({
  name,
  value,
  current,
  label,
  hint,
  onSelect,
}: {
  name: string
  value: T
  current: T
  label: string
  hint?: string
  onSelect: (value: T) => void
}) {
  const hintId = useId()
  return (
    <div className="flex flex-col gap-1">
      <label>
        <input
          type="radio"
          name={name}
          value={value}
          checked={current === value}
          aria-describedby={hint ? hintId : undefined}
          onChange={() => onSelect(value)}
        />
        {label}
      </label>
      {hint && (
        <span id={hintId} className="field-hint">
          {hint}
        </span>
      )}
    </div>
  )
}
