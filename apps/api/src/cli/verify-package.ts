/** `pnpm package:verify <file>`: checks a school data package against its manifest. Reads only. */
import { verifyPackage } from '../data/export/package.js';

const path = process.argv[2];
if (!path) throw new Error('Give the path of the package to check');
const result = await verifyPackage(path);
if (result.ok) {
  const { manifest } = result;
  console.log(`Whole: ${manifest!.files.length} data files and ${manifest!.documents.length} documents of ${manifest!.school.name}, exported ${manifest!.exportedAt}.`);
} else {
  for (const problem of result.problems) console.error(problem);
  process.exitCode = 1;
}
