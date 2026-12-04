import base64
import io
import re
from datetime import datetime
from pypdf import PdfReader
from odoo import api, fields, models
from odoo.exceptions import UserError


# GET THE BASE CLASS 'MODEL' ORM CORE FIELDS & METHODS  
class AccountMove(models.Model):
    # THEN SET CURRENT CLASS'S FIELD & METHODS INTO 'ACCOUNT.MOVE' DATABASE 
    _inherit = 'account.move'

    # DEFINE VARIABLE TO STORE RAW FILE BYTES
    pdf_bill_file = fields.Binary(string="Upload Vendor Bill (PDF)", attachment=False)
    # DEFINE ANOTHER VARIABLE TO STORE & SHOW THE FILE NAME ON ODOO UI FORM
    pdf_bill_filename = fields.Char(string="PDF Filename")

    # PRE-FILL BILL DATE SO ODOO ALLOWS SAVING WHEN YOU CLICK THE BUTTON
    @api.model
    def default_get(self, fields_list):
        res = super().default_get(fields_list)
        # CHECK THE DOCUMENT TYPE IS 'IN_INVOICE' OR 'IN_REFUND' AND 'INVOICE_DATE' HAS NOT FILLED
        if res.get('move_type') in ('in_invoice', 'in_refund') and not res.get('invoice_date'):
            # PRE-FILL THE BILL DATE.
            res['invoice_date'] = fields.Date.context_today(self)
        # OTHERWISE RETURN THE RES OF FIELD LIST AS IT IS.
        return res

    # RUNS ONLY WHEN YOU CLICK THE "AUTO-FILL FROM PDF" BUTTON
    def action_extract_pdf_data(self):
        # GET THE RECORD INSTANCE
        for rec in self:
            # GET THE RAW FILE DATA 
            raw_data = rec.with_context(bin_size=False).pdf_bill_file
            # IF DIRECTLY CLICK ON THE BUTTON  WITHOUT UPLOAD THE FILE.
            if not raw_data:
                raise UserError("Please upload a PDF file first before clicking Auto-Fill.")

            # UNWRAP ODOO 20'S BINARYBYTES / MEMORYVIEW / STR INTO STANDARD PYTHON BYTES
            if isinstance(raw_data, bytes):
                raw_bytes = raw_data
            elif isinstance(raw_data, memoryview):
                raw_bytes = raw_data.tobytes()
            elif isinstance(raw_data, str):
                raw_bytes = raw_data.encode('latin-1')
            elif hasattr(raw_data, 'read'):
                raw_bytes = raw_data.read()
            else:
                try:
                    with raw_data as f:
                        raw_bytes = f.read()
                except TypeError:
                    raw_bytes = bytes(raw_data)

            # ONLY BASE64-DECODE IF IT DOESN'T ALREADY START WITH THE %PDF HEADER
            if raw_bytes.startswith(b'%PDF'):
                pdf_bytes = raw_bytes
            else:
                try:
                    pdf_bytes = base64.b64decode(raw_bytes)
                except Exception as e:
                    raise UserError(f"Could not decode uploaded file: {e}")

            if not pdf_bytes.startswith(b'%PDF'):
                raise UserError(f"Invalid PDF data received ({pdf_bytes[:30]!r}).")

            reader = PdfReader(io.BytesIO(pdf_bytes))
            raw_text = "\n".join(page.extract_text() or "" for page in reader.pages)
            if not raw_text.strip():
                raise UserError("No readable text found in this PDF (it may be a scanned image).")

            vals = rec._parse_pdf_text(raw_text, rec.pdf_bill_filename)
            if vals:
                rec.write(vals)

    # FUNCTION TO PARSE THE PDF DATE
    def _parse_pdf_date(self, raw_text):
        date_match = re.search(
            r'(?:INVOICE\s*DATE|BILL\s*DATE|DATE)[:\s]*([A-Za-z]+\s+\d{1,2},?\s*\d{4}|\d{1,4}[-/]\d{1,2}[-/]\d{2,4})',
            raw_text,
            re.I
        )
        if not date_match:
            return False

        date_str = date_match.group(1).strip()
        for fmt in ('%B %d, %Y', '%b %d, %Y', '%Y-%m-%d', '%d/%m/%Y', '%m/%d/%Y', '%d-%m-%Y'):
            try:
                return datetime.strptime(date_str, fmt).date()
            except ValueError:
                continue
        return False

    # FUNCTION TO PASE PDF_TEXT
    def _parse_pdf_text(self, raw_text, filename=None):
        vals = {}

        # 1. VENDOR (PARTNER_ID)
        vendor_match = re.search(r'^\s*(.+?)\s+INVOICE\b', raw_text, re.M)
        if vendor_match:
            vendor_name = vendor_match.group(1).strip()
            partner = self.env['res.partner'].search([('name', '=ilike', vendor_name)], limit=1)
            if not partner:
                partner = self.env['res.partner'].create({
                    'name': vendor_name,
                    'supplier_rank': 1,
                })
            vals['partner_id'] = partner.id

        # 2. BILL DATE (INVOICE_DATE)
        parsed_date = self._parse_pdf_date(raw_text)
        if parsed_date:
            vals['invoice_date'] = parsed_date

        # 3. BILL REFERENCE (REF)
        inv_match = re.search(r'INVOICE\s*#\s*([A-Z0-9-]+)', raw_text, re.I)
        if inv_match:
            vals['ref'] = inv_match.group(1).strip()

        # 4. LINE ITEMS (INVOICE_LINE_IDS)
        line_commands = [(5, 0, 0)]
        item_pattern = re.finditer(
            r'(Laundry service[^\n(]*\([^)]+\)[^\n(]*\(\s*(\d+(?:\.\d+)?)\s*(?:p[a-z]*)?\s*x\s*\$\s*(\d*\.?\d+)\s*\))',
            raw_text,
            re.I
        )
        for match in item_pattern:
            line_commands.append((0, 0, {
                'name': match.group(1).strip(),
                'quantity': float(match.group(2)),
                'price_unit': float(match.group(3)),
            }))

        if len(line_commands) == 1:
            total_match = re.search(r'TOTAL\s*\$?\s*([\d,]+\.\d{2})', raw_text, re.I)
            if total_match:
                line_commands.append((0, 0, {
                    'name': f"Imported from {filename or 'PDF'}",
                    'quantity': 1.0,
                    'price_unit': float(total_match.group(1).replace(',', '')),
                }))

        if len(line_commands) > 1:
            vals['invoice_line_ids'] = line_commands

        return vals
