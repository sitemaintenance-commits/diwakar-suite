// The Candidate Information Form HR sends to every new candidate (as in
// hr_admin@diwakarsolar.com's own e-mail), once, as a reply in the thread.

const LINES = [
  'Diwakar Renewable & Infra Pvt. Ltd.',
  '',
  'Please share the following details for further processing:',
  '',
  'Candidate Information Form',
  '',
  'Name:',
  '',
  'General Details About Overall Work Experience:',
  '',
  'Total Overall Experience:',
  'Position Applied for:',
  '',
  'For Solar Technician',
  'Total Experience in Solar Ground-Mounted O&M:',
  '',
  'Current Employment Details',
  '',
  'Current Company Name:',
  'Current Location:',
  'Currently Working (Yes/No):',
  'Current Position:',
  'Current Department:',
  'Notice Period:',
  '',
  'Compensation Details',
  '',
  'Current CTC:',
  'Current Monthly In-Hand Salary:',
  'Expected CTC:',
  '',
  'Education Details',
  '',
  'Highest Qualification (ITI / Diploma / Degree, Branch, Year of Passing):',
  '',
  'Personal Details',
  '',
  'Hometown / Permanent Address:',
  'Preferred Job Location:',
  '',
  'Contact No:',
  'Email Id:',
  '',
  '**Thanks & Regards,',
  'HR Team',
  'Diwakar Renewable & Infra Pvt. Ltd.',
];

export const FORM_TEXT = LINES.map((l) => l.replace(/^## |^\*\*/, '')).join('\n');

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
export const FORM_HTML = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#222">${
  LINES.map((l) => (l === '' ? '<br>' : l.startsWith('**') ? `<b>${esc(l.replace(/^## |^\*\*/, ''))}</b><br>` : `${esc(l)}<br>`)).join('')
}</div>`;
