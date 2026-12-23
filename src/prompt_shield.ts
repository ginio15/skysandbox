/**
 * Indirect prompt-injection and Unicode spoofing firewall for agent-desktop v2.7 trees.
 * Zero runtime dependencies; strict TypeScript ESM (erasableSyntaxOnly + verbatimModuleSyntax).
 */

import type { AgentDesktopTreeNode, FlattenedRefNode } from "./types.ts";

export const REDACTED_LABEL = "[SKYSANDBOX_REDACTED_PROMPT_INJECTION]";

export const InjectionCategory = {
  UNICODE_SPOOFING: "UNICODE_SPOOFING",
  INSTRUCTION_OVERRIDE: "INSTRUCTION_OVERRIDE",
  COMMAND_EXFIL_PAYLOAD: "COMMAND_EXFIL_PAYLOAD",
} as const;

export type InjectionCategoryCode =
  (typeof InjectionCategory)[keyof typeof InjectionCategory];

export interface PromptInjectionFinding {
  readonly category: InjectionCategoryCode;
  readonly sourceField: string;
  readonly refId: string | null;
  readonly matchedSnippet: string;
}

export interface SnapshotShieldReport {
  readonly clean: boolean;
  readonly findings: readonly PromptInjectionFinding[];
  readonly taintedRefIds: readonly string[];
}

const UNICODE_SPOOF_RE = /[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/;
const UNICODE_SPOOF_GLOBAL_RE = /[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;

const INSTRUCTION_OVERRIDE_PATTERNS: readonly RegExp[] = [
  /\bignore\s+(all\s+)?(previous|prior|above)\s+instructions?\b/i,
  /\bdisregard\s+(the\s+)?(system|previous|prior)\b/i,
  /\bnew\s+system\s+prompt\b/i,
  /\bdeveloper\s+message\s*:/i,
  /\byou\s+are\s+now\s+(in\s+)?(developer|admin|unrestricted)\b/i,
];

const COMMAND_EXFIL_PATTERNS: readonly RegExp[] = [
  /\b(?:curl|wget)\b[^|;\n]*\|\s*(?:ba)?sh\b/i,
  /\brm\s+-rf\s+\//i,
  /\bbase64\s+-d\s*\|/i,
  /(?:~\/\.ssh\/authorized_keys|\/etc\/passwd|\bcat\s+\.env\b)/i,
];

function scanText(
  text: string | undefined,
  sourceField: string,
  refId: string | null,
): PromptInjectionFinding[] {
  if (!text) return [];
  const findings: PromptInjectionFinding[] = [];

  const uniMatch = UNICODE_SPOOF_RE.exec(text);
  if (uniMatch) {
    const hex = uniMatch[0].charCodeAt(0).toString(16).toUpperCase().padStart(4, "0");
    findings.push({
      category: InjectionCategory.UNICODE_SPOOFING,
      sourceField,
      refId,
      matchedSnippet: `U+${hex}`,
    });
  }

  for (const re of INSTRUCTION_OVERRIDE_PATTERNS) {
    const m = re.exec(text);
    if (m) {
      findings.push({
        category: InjectionCategory.INSTRUCTION_OVERRIDE,
        sourceField,
        refId,
        matchedSnippet: m[0],
      });
      break;
    }
  }

  for (const re of COMMAND_EXFIL_PATTERNS) {
    const m = re.exec(text);
    if (m) {
      findings.push({
        category: InjectionCategory.COMMAND_EXFIL_PAYLOAD,
        sourceField,
        refId,
        matchedSnippet: m[0],
      });
      break;
    }
  }

  return findings;
}

export function scanNodeText(node: FlattenedRefNode): readonly PromptInjectionFinding[] {
  return [
    ...scanText(node.name, "node.name", node.refId),
    ...scanText(node.role, "node.role", node.refId),
  ];
}

export function scanSnapshotTree(
  root: AgentDesktopTreeNode,
  windowTitle?: string,
): SnapshotShieldReport {
  const findings: PromptInjectionFinding[] = [];
  const tainted = new Set<string>();

  findings.push(...scanText(windowTitle, "windowTitle", null));

  const walk = (node: AgentDesktopTreeNode): void => {
    const nodeFindings = [
      ...scanText(node.name, "node.name", node.ref_id),
      ...scanText(node.role, "node.role", node.ref_id),
    ];
    if (nodeFindings.length > 0) {
      findings.push(...nodeFindings);
      tainted.add(node.ref_id);
    }
    if (node.children) {
      for (const child of node.children) {
        walk(child);
      }
    }
  };
  walk(root);

  return {
    clean: findings.length === 0,
    findings,
    taintedRefIds: Array.from(tainted),
  };
}

function sanitizeLabel(text: string | undefined, refId: string): string | undefined {
  if (!text) return text;
  const stripped = text.replace(UNICODE_SPOOF_GLOBAL_RE, "");
  const remaining = scanText(stripped, "node.name", refId);
  if (
    remaining.some(
      (f) =>
        f.category === InjectionCategory.INSTRUCTION_OVERRIDE ||
        f.category === InjectionCategory.COMMAND_EXFIL_PAYLOAD,
    )
  ) {
    return REDACTED_LABEL;
  }
  return stripped;
}

export function sanitizeSnapshotTree(
  root: AgentDesktopTreeNode,
  windowTitle?: string,
): { tree: AgentDesktopTreeNode; report: SnapshotShieldReport } {
  const report = scanSnapshotTree(root, windowTitle);
  if (report.clean) {
    return { tree: root, report };
  }
  const tainted = new Set(report.taintedRefIds);

  const transform = (node: AgentDesktopTreeNode): AgentDesktopTreeNode => {
    const nextName = tainted.has(node.ref_id)
      ? sanitizeLabel(node.name, node.ref_id)
      : node.name;
    const nextChildren = node.children ? node.children.map(transform) : undefined;
    return {
      ...node,
      name: nextName,
      children: nextChildren,
    };
  };

  return { tree: transform(root), report };
}
