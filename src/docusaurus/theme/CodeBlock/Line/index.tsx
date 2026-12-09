/**
 * Line renderer override contributed by the plugin: annotates the line's
 * tokens against the API index before handing the line to the original
 * Line. Annotation resolves identifiers with real snippet context (import
 * aliases, inferred local types, shadowing binds), so every Line must see
 * the whole code block, available from the code block context.
 */
import { useMemo, type ReactNode } from 'react';
import OriginalLine from '@theme-init/CodeBlock/Line';
import { useCodeBlockContext } from '@docusaurus/theme-common/internal';
import { useLocation } from '@docusaurus/router';
import { annotateLines, isAnnotatedLanguage, type PrismToken } from '../../../../lib/annotate';
import { getSiteIndex, siteConfig } from '../../../site-data';

interface LineProps {
  line: PrismToken[];
  classNames?: string[];
  showLineNumbers?: boolean;
  getLineProps: (input: Record<string, unknown>) => Record<string, unknown>;
  getTokenProps: (input: { token: unknown; key?: number }) => Record<string, unknown>;
  [key: string]: unknown;
}

const lineIndices = new WeakMap<object, Map<PrismToken[], number>>();

/**
 * 0-based index of `line` within `metadata`'s code block. Theme-classic's
 * `CodeBlock/Content` maps `lines.map((line, i) => <Line key={i} line={line} />)`
 * in source order without passing `i`, and each `line` token array is a
 * fresh reference from `prism-react-renderer`.
 */
function lineIndexFor(metadata: object, line: PrismToken[]): number {
  let map = lineIndices.get(metadata);
  if (!map) {
    map = new Map();
    lineIndices.set(metadata, map);
  }
  let idx = map.get(line);
  if (idx === undefined) {
    idx = map.size;
    map.set(line, idx);
  }
  return idx;
}

export default function CodeBlockLine(props: LineProps): ReactNode {
  const { metadata } = useCodeBlockContext();
  const { pathname } = useLocation();
  const { languages, exclude } = siteConfig();
  const lineIndex = lineIndexFor(metadata, props.line);
  // The route is the same during server rendering and hydration, so an
  // excluded page renders identically on both sides.
  const annotate =
    isAnnotatedLanguage(metadata.language, languages) &&
    !exclude.some((prefix) => pathname.startsWith(prefix));
  const annotatedLine = useMemo(
    () =>
      annotate
        ? annotateLines(
            props.line,
            metadata.code,
            metadata.language,
            getSiteIndex(),
            languages,
            lineIndex,
          )
        : props.line,
    [annotate, props.line, metadata.code, metadata.language, languages, lineIndex],
  );
  return <OriginalLine {...props} line={annotatedLine} />;
}
