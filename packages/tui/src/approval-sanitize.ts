// Cleans an approval request before anything draws it.

import type { ApprovalViewRequest } from './approval-view.js';
import { sanitizeLaneText } from './lane-text.js';

// Sanitise a request at ingress: capability, tool name, command, paths and
// justification are all model/tool-supplied strings, and renderApprovalLines
// renders them raw (its own tests pin that). Cleaning here means every render
// path downstream — the card and the transcript — is covered by one choke point.
export function sanitizeRequest(
  request: ApprovalViewRequest,
): ApprovalViewRequest {
  const paths =
    request.paths === undefined
      ? undefined
      : request.paths.map((path) => sanitizeLaneText(path));
  const { cause, ...rest } = request;
  // Offsets hold only for a command that cleaning left as it was.
  const pointed =
    cause !== undefined &&
    request.command !== undefined &&
    sanitizeLaneText(request.command) === request.command;
  return {
    ...rest,
    ...(pointed ? { cause } : {}),
    ...(request.scratchVersion === undefined
      ? {}
      : {
          scratchVersion: {
            ...request.scratchVersion,
            path: sanitizeLaneText(request.scratchVersion.path),
          },
        }),
    capability: sanitizeLaneText(request.capability),
    toolName: sanitizeLaneText(request.toolName),
    ...(request.command === undefined
      ? {}
      : { command: sanitizeLaneText(request.command) }),
    ...(paths === undefined ? {} : { paths }),
    ...(request.justification === undefined
      ? {}
      : { justification: sanitizeLaneText(request.justification) }),
    ...(request.summary === undefined
      ? {}
      : { summary: sanitizeLaneText(request.summary) }),
    ...(request.preview === undefined
      ? {}
      : { preview: sanitizePreview(request.preview) }),
  };
}

// A preview carries file content — untrusted like the rest.
// Each diff row is cleaned after its number prefix, so tabs expand from the
// content's own first column.
function sanitizePreview(
  preview: NonNullable<ApprovalViewRequest['preview']>,
): NonNullable<ApprovalViewRequest['preview']> {
  if (preview.kind === 'write') {
    return { ...preview, preview: sanitizeLaneText(preview.preview) };
  }
  return {
    ...preview,
    text: preview.text
      .split('\n')
      .map((row) => {
        const hit = /^([-+ ] *\d+ )(.*)$/u.exec(row);
        return hit === null
          ? sanitizeLaneText(row)
          : `${hit[1]}${sanitizeLaneText(hit[2] ?? '')}`;
      })
      .join('\n'),
  };
}
