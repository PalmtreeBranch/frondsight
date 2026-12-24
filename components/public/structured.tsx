/** What a page is, once more for search engines. A text in it could hold a "<", which would end the element. */
export const Structured = ({ data }: { data: object }) => <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify({ "@context": "https://schema.org", ...data }).replaceAll("<", "\\u003c") }} />;
