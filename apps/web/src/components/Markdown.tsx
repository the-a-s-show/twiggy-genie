import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { cx } from "./ui";

/**
 * Assistant markdown. Raw HTML is not rendered (react-markdown's default), so
 * any markup echoed from merchant text shows as plain text.
 */
export function Markdown({ text, streaming }: { text: string; streaming?: boolean }) {
  return (
    <div
      className={cx(
        "prose prose-sm prose-stone max-w-none prose-p:my-1.5 prose-ul:my-1.5 prose-ol:my-1.5 prose-li:my-0.5 prose-headings:mb-2 prose-headings:mt-3 prose-table:my-2 prose-th:px-2 prose-td:px-2 prose-strong:text-stone-900",
        streaming && "[&>*:last-child]:streaming-caret",
      )}
    >
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ href, children }) => (
            <a href={href} target="_blank" rel="noopener noreferrer">
              {children}
            </a>
          ),
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}
