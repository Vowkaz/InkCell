import { expect, it } from 'vitest'
import { type Lang, texts, translate } from '../web/src/texts.ts'

const messages = [
  'In team mode, other computers need HTTPS. Ask an administrator for the right address.',
  'Administrators can already open every workbook.',
  'You can only read this workbook.',
  'Only who manages this workbook can do that.',
  'Only a person can manage a workbook.',
  'Sign in to InkCell first.',
  'Only an administrator can do that.', 'Only a person can ask Claude.', 'Only a person can open a link.',
  'The name or the password is wrong.',
  'Too many attempts. Wait 15 minutes and try again.',
  'This invitation no longer works. Ask an administrator for a new one.',
  'The password needs at least 10 characters.',
  'There is already an account with that name.',
  'This account does not exist.',
  'This is the last administrator. Add another one first.',
  'Team mode is off.', 'Team mode is already on.', 'Team mode only changes on the computer that runs InkCell.',
  'Sharing is off in team mode.',
  'The current password is wrong.',
  'Done.', 'Stopped. No changes were kept.', 'No changes were kept.', 'Something went wrong in the app. No changes were kept.',
  'Claude did not return a script. Try again.', 'This needs the web. Turn on Web and send it again.', 'Nothing was found.', 'Not searched: a request can look up 5 questions.',
  'Claude asked for a web search too late, after writing the script. Send the request again.\n\nNo changes were kept.', 'This needs the web. Turn on Web and send it again.\n\nNo changes were kept.',
  'The result still was not right after 4 tries.', 'This workbook does not exist.', 'Your Claude subscription limit has been reached. It resets at 12/23/2026, 5:00:00 PM.',
  'Claude Code is signed out. Run `claude` in a terminal, sign in with /login, then try again.', 'Claude Code is signed out. Sign in, then try again.',
  'Only the owner of this InkCell can do that.', 'This link no longer works. Ask for a new one.', 'Sharing only works on the computer that runs InkCell.', 'Someone changed the workbook just now, so nothing was undone. Look at it and try again.',
  'Signing in only works on the computer that runs InkCell.', 'Claude Code did not give a sign-in link. Update it, or run `claude` in a terminal and sign in with /login.',
  'That code did not work. Sign in again to get a new one.', 'This sign-in is over. Start again.', 'Could not sign out. Run `claude auth logout` in a terminal.', 'That is not a sign-in code. Copy it again from the Claude page.', 'Claude stopped with an error: exit code 1',
  '"Big" is too large. The limit is 100000 rows and 500 columns.', '1 formula could not be calculated here and shows an error. Ask Claude to rewrite it.',
  '3 formulas could not be calculated here and show an error. Ask Claude to rewrite them.', 'Merged cells were split; the value stays in the first cell.',
  'Only .xlsx, .csv and .pdf files can be opened.', 'Could not read banco a.pdf: It is protected by a password.', 'Could not read b.PDF: It could not be read.',
  'The other PDFs were read. Go on without these, or open all of them again.', 'No PDF could be read, so there is nothing to build.', 'What was read from the PDFs is no longer here. Open them again.',
  'Claude wanted to search the web, which is off while a request uses PDFs. Try again, and leave out what needs a search.\n\nNo changes were kept.',
  'x.pdf is not a PDF.', 'x.pdf is larger than 20 MB.', 'These PDFs add up to more than 100 MB.', 'Too many PDFs. The limit is 20 at a time.',
  'Opened budget.xlsx', 'Created', 'Undid: Edited A1 in Sheet1', 'Pasted C16:L16 in Sheet1', 'Cleared A1 in Sheet1',
  'Changed A1, A3:M4 and 10 more ranges in Sheet1', 'Recalculated D2 in Sheet1', 'Sorted A1:B9 in Sheet1', 'Resized columns in Sheet1', 'Resized rows in Sheet1',
  'Inserted 1 row in Sheet1', 'Deleted 3 columns in Sheet1', 'Added tab Extra', 'Renamed tab Old to New', 'Deleted tab Old',
  'No list was found here. Select it with its headers in the first row.', 'There is no table in Sheet1.', 'Column F is outside the table.',
  'Made A1:C9 a table in Sheet1', 'Turned the table back into plain cells in Sheet1', 'Sorted by column B in Sheet1', 'Filtered column B in Sheet1', 'Removed the filter from column B in Sheet1',
  'Shapes and text boxes were left out.', 'The charts of this file could not be read and were left out.', '"Chart1" has only a chart and was left out.',
  'Pivot charts in "Data" that became normal charts, because pivot tables are not kept: 2.', 'Charts in "Data" taken out of a group of shapes: 1.',
  'Charts in "Data" that keep their last values, because their data comes from another file or a name that moves: 1.', 'Charts in "Data" that could not be read and were left out: 1.',
  'Charts in "Data" over the limit, which were left out: 1.', 'The chart "Sales" in "Data" now also shows rows or columns that were hidden.',
  'Removed the chart "Sales" from Data, because its data was deleted', 'Removed 1 series from the chart "Sales" in Data, because the data was deleted',
  'Moved the chart "Sales" in Data', 'Resized the chart "Sales" in Data', 'Deleted the chart "Sales" from Data', 'There is no chart in Data.', 'There is no chart 7 in Data. Charts: 1, 2.',
  'Changed the chart "Sales" in Data',
  'Created the chart "Sales" in Data',
  'The new type of the chart "Sales" in Data left out trend lines, gradients and pictures, the second axis',
  'Charts in "Data" that lost series hidden by a filter, because their data could not be followed: 1.', 'The new type of the chart "Sales" in Data left out stacking, the logarithmic scale',
]
it('translates every message of the server', () => {
  for (const lang of ['pt', 'zh', 'ru', 'ja'] as Lang[]) for (const m of messages) {
    const said = translate(texts[lang], m)
    expect(said, `${lang}: ${m}`).not.toBe(m)
    expect(said, `${lang}: ${m}`).not.toMatch(/undefined|more ranges|No changes/)
  }
})
it('keeps names, numbers and ranges', () => {
  expect(translate(texts.pt, 'Changed A1, A3:M4 and 10 more ranges in Contas in dia')).toBe('Mudou A1, A3:M4 e mais 10 intervalos em Contas in dia')
  expect(translate(texts.pt, 'Undid: Pasted C16:L16 in Resumo')).toBe('Desfez: Colou C16:L16 em Resumo')
  expect(translate(texts.pt, 'Claude stopped with an error: exit code 1\n\nNo changes were kept.')).toBe('O Claude parou com um erro: exit code 1\n\nNada mudou na planilha.')
})
it('translates why a PDF could not be read', () => {
  expect(translate(texts.pt, 'Could not read banco.pdf: It is protected by a password.')).toBe('Não consegui ler banco.pdf: Está protegido por senha. Salve uma cópia sem senha e abra essa.')
})
it('leaves alone what Claude wrote', () => {
  const words = 'O CDI de janeiro foi 1,16%.\nChanged my mind in the end.'
  expect(translate(texts.pt, words)).toBe(words)
})
