/**
 * Scan all user's Google Sheets: tab names, column headers (row 1), row counts, last modified.
 * NO cell data beyond headers.
 *
 * Input (stdin JSON): {} (empty object)
 * Output (stdout JSON): { success, message, data: ScanSheetsResult }
 */
import { getDriveClient, getSheetsClient, readInput, writeResult } from '../lib/auth.js';

interface SheetInfo {
  id: string;
  name: string;
  tabs: string[];
  columnHeaders: Record<string, string[]>;
  lastModified: string;
  rowCounts: Record<string, number>;
}

interface ScanSheetsResult {
  sheets: SheetInfo[];
  scannedAt: string;
}

async function main() {
  readInput<Record<string, never>>();

  const drive = getDriveClient();
  const sheets = getSheetsClient();

  // List all spreadsheets via Drive API
  const allSheets: Array<{ id: string; name: string; lastModified: string }> = [];
  let pageToken: string | undefined;

  do {
    const res = await drive.files.list({
      q: "mimeType='application/vnd.google-apps.spreadsheet' and trashed=false",
      fields: 'nextPageToken, files(id, name, modifiedTime)',
      pageSize: 100,
      pageToken,
    });

    for (const file of res.data.files || []) {
      if (file.id && file.name) {
        allSheets.push({
          id: file.id,
          name: file.name,
          lastModified: file.modifiedTime || '',
        });
      }
    }

    pageToken = res.data.nextPageToken || undefined;
  } while (pageToken);

  // For each spreadsheet, get metadata and headers
  const results: SheetInfo[] = [];

  for (const file of allSheets) {
    try {
      // Get spreadsheet metadata (tab names and grid properties)
      const meta = await sheets.spreadsheets.get({
        spreadsheetId: file.id,
        fields: 'sheets(properties(title,gridProperties(rowCount,columnCount)))',
      });

      const sheetTabs = meta.data.sheets || [];
      const tabNames = sheetTabs.map((s) => s.properties?.title || 'Untitled');
      const rowCounts: Record<string, number> = {};
      const columnHeaders: Record<string, string[]> = {};

      for (const tab of sheetTabs) {
        const title = tab.properties?.title || 'Untitled';
        rowCounts[title] = tab.properties?.gridProperties?.rowCount || 0;
      }

      // Batch-read row 1 from all tabs for headers
      if (tabNames.length > 0) {
        const ranges = tabNames.map((t) => `'${t}'!1:1`);
        const headerRes = await sheets.spreadsheets.values.batchGet({
          spreadsheetId: file.id,
          ranges,
        });

        for (const vr of headerRes.data.valueRanges || []) {
          // Extract tab name from the range string (e.g. "'Sheet1'!A1:Z1")
          const rangeStr = vr.range || '';
          const match = rangeStr.match(/^'?(.+?)'?!/);
          const tabName = match ? match[1] : rangeStr;
          const row = vr.values?.[0] || [];
          columnHeaders[tabName] = row.map((v: unknown) => String(v ?? ''));
        }

        // Fill in any tabs that had no header data
        for (const t of tabNames) {
          if (!columnHeaders[t]) {
            columnHeaders[t] = [];
          }
        }
      }

      results.push({
        id: file.id,
        name: file.name,
        tabs: tabNames,
        columnHeaders,
        lastModified: file.lastModified,
        rowCounts,
      });
    } catch (err: unknown) {
      // Skip sheets we can't access (permissions, deleted, etc.)
      const message = err instanceof Error ? err.message : String(err);
      if (!message.includes('not found') && !message.includes('403')) {
        // Log non-permission errors but continue
      }
    }
  }

  const data: ScanSheetsResult = {
    sheets: results,
    scannedAt: new Date().toISOString(),
  };

  writeResult({
    success: true,
    message: `Scanned ${results.length} spreadsheets`,
    data,
  });
}

main().catch((err) => {
  writeResult({ success: false, message: `Sheets scan failed: ${err.message}` });
});
