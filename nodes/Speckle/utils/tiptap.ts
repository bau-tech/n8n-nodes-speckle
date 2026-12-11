/** Wraps plain text in the minimal TipTap document Speckle expects for comment/issue bodies. */
export const buildTipTapDoc = (text: string) => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});

/** Issue/comment title derived from the first line of the text. */
export const issueTitle = (text: string): string => {
  const firstLine = text.split('\n')[0].trim();
  return (firstLine.length > 80 ? firstLine.slice(0, 77) + '...' : firstLine) || 'Comment';
};
