import { dayFilePath } from "../../../open-record/contract";
import { renderDatapackage } from "../../../open-record/datapackage";
import { renderDayFile } from "../../../open-record/day-file";
import { renderMethodology } from "../../../open-record/methodology";
import { buildModel, recordSourceHosts } from "../../../open-record/render";
import { gapRows, revisionRows, valueRows, type PublishedSource } from "../../published";

/**
 * One file of a recorded day as this package's code renders the day's published rows, with the generation id it was
 * served with. Not a recording: the recorded day predates the package's schema version, so a test that needs a file
 * whose render check can fail starts from this one.
 */
export async function renderedNow(source: PublishedSource, date: string, path: string): Promise<string> {
  const body = async (p: string) => {
    const f = await source.get(p);
    if (!f) throw new Error(`${p} is not in the recording`);
    return f.body;
  };
  const model = buildModel(valueRows(await body("values.csv")), gapRows(await body("gaps.csv")), revisionRows(await body("revisions.csv")));
  const generation = (JSON.parse(await body(path)) as { generation_id: string }).generation_id;
  const hosts = recordSourceHosts(model);
  if (path === "datapackage.json") return renderDatapackage(hosts, generation);
  if (path === "methodology.json") return renderMethodology(model, hosts, generation);
  if (path === dayFilePath(date)) return renderDayFile(model, date, generation);
  throw new Error(`${path}: no rendering here`);
}
