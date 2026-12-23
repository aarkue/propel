import type { Ocpn, OcpnInput } from "../viz/types";

/** An {@link Ocpn} from an {@link OcpnInput}: missing markings become empty. A complete net is
 *  returned as is. */
export function normalizeOcpn(input: Ocpn | OcpnInput): Ocpn {
  if (input.initial_marking && input.final_marking) return input as Ocpn;
  return { ...input, initial_marking: input.initial_marking ?? {}, final_marking: input.final_marking ?? {} };
}
