import { useEffect, useState } from 'react'

interface TranscriptReviewProps {
  text: string
  onChange: (text: string) => void
  onSend: () => void
  onDiscard: () => void
}

/** Editable transcript review before sending (push-to-talk flow). */
export function TranscriptReviewInline(p: TranscriptReviewProps): React.JSX.Element {
  const [value, setValue] = useState(p.text)
  useEffect(() => setValue(p.text), [p.text])
  return (
    <div style={{ padding: '4px 6px' }}>
      <textarea
        rows={2}
        value={value}
        onChange={(e) => {
          setValue(e.target.value)
          p.onChange(e.target.value)
        }}
      />
      <div className="row" style={{ marginTop: 6 }}>
        <button className="primary small" onClick={p.onSend}>
          Send to Blob
        </button>
        <button className="small" onClick={p.onDiscard}>
          Discard
        </button>
        <span className="muted">Edit the transcript before sending if needed.</span>
      </div>
    </div>
  )
}
