/**
 * NowTrades Export Utilities
 * Export data to PDF, CSV, and generate QR codes
 */

class ExportUtility {
  constructor() {
    this.pdfLibLoaded = false;
    this.pdfLibLoading = null;
    this.qrCodeLibLoaded = false;
  }

  // Load jsPDF library dynamically. It is served from our own origin: the site's
  // Content-Security-Policy does not allow scripts from cdnjs.cloudflare.com, so loading it from
  // there is blocked and every PDF export failed.
  loadPDFLib() {
    if (this.pdfLibLoaded || window.jspdf?.jsPDF) {
      this.pdfLibLoaded = true;
      return Promise.resolve();
    }

    // A second request while the first is still loading waits for it instead of adding a second
    // <script>; a failed load is forgotten so the next attempt tries again.
    if (this.pdfLibLoading) {
      return this.pdfLibLoading;
    }

    this.pdfLibLoading = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = '/assets/js/vendor/jspdf.umd.min.js?v=4.2.1';
      script.addEventListener('load', () => {
        this.pdfLibLoaded = true;
        this.pdfLibLoading = null;
        resolve();
      });
      script.addEventListener('error', () => {
        script.remove();
        this.pdfLibLoading = null;
        reject(new Error('The PDF library could not be loaded'));
      });
      document.head.appendChild(script);
    });
    return this.pdfLibLoading;
  }

  // Load QRCode library dynamically
  loadQRCodeLib() {
    if (this.qrCodeLibLoaded || typeof QRCode !== 'undefined') {
      this.qrCodeLibLoaded = true;
      return Promise.resolve();
    }

    return new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js';
      script.addEventListener('load', () => {
        this.qrCodeLibLoaded = true;
        resolve();
      });
      script.addEventListener('error', reject);
      document.head.appendChild(script);
    });
  }

  // Export data to CSV
  exportToCSV(data, filename = 'export.csv') {
    if (!data || data.length === 0) {
      throw new Error('No data to export');
    }

    // Get headers from first object
    const headers = Object.keys(data[0]);

    // Create CSV content
    let csv = `${headers.join(',')}\n`;

    data.forEach(row => {
      const values = headers.map(header => {
        let value = row[header] || '';

        // Escape quotes and wrap in quotes if contains comma
        if (typeof value === 'string') {
          value = value.replace(/"/g, '""');
          if (value.includes(',') || value.includes('\n') || value.includes('"')) {
            value = `"${value}"`;
          }
        }

        return value;
      });

      csv += `${values.join(',')}\n`;
    });

    // Create download link
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    const url = URL.createObjectURL(blob);

    link.setAttribute('href', url);
    link.setAttribute('download', filename);
    link.style.display = 'none';

    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);

    URL.revokeObjectURL(url);
  }

  // Export the same reconciled costs and payments shown on the project budget page.
  async exportBudgetToPDF(budgetData, filename = 'nowtrades-budget.pdf') {
    await this.loadPDFLib();

    const { jsPDF } = window.jspdf;
    const doc = new jsPDF();
    const currency = new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'GBP' });
    const money = value => currency.format(value);
    const figures = budgetData.figures;
    const left = 12;
    const right = 198;
    const bottom = 277;
    const lineHeight = 4;
    const navy = [20, 39, 65];
    let y = 17;

    doc.setProperties({ title: 'NowTrades | Project budget', creator: 'NowTrades' });
    doc.setTextColor(...navy);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(20);
    doc.text('NowTrades | Project budget', left, y);
    y += 9;
    doc.setFontSize(11);
    doc.setFont('helvetica', 'normal');
    const projectLines = doc.splitTextToSize(
      budgetData.projectName || 'Device budget',
      right - left
    );
    doc.text(projectLines, left, y);
    y += projectLines.length * 5;
    doc.setFontSize(9);
    doc.text(new Date().toLocaleDateString('en-GB'), left, y);
    y += 12;

    doc.setFontSize(11);
    doc.setFont('helvetica', 'bold');
    doc.text('Budget summary', left, y);
    y += 7;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(10);

    const summary = [
      ['Budget', figures.hasBudget ? money(figures.budget) : 'Not set'],
      ['Planned estimates', money(figures.planned)],
      ['Known actual costs', money(budgetData.actual)],
      ['Committed costs', money(figures.committed)],
      ['Paid', money(figures.paid)],
      ['Left to pay', money(figures.toPay)],
    ];
    if (figures.hasBudget) {
      summary.push([
        figures.isOver ? 'Over budget by' : 'Remaining budget',
        money(figures.isOver ? figures.overBy : figures.remaining),
      ]);
    }
    for (const [label, value] of summary) {
      doc.text(label, left, y);
      doc.text(value, 105, y, { align: 'right' });
      y += 6;
    }
    doc.setFontSize(9);
    doc.text('Committed costs use the actual cost where known, otherwise the estimate.', left, y);
    y += 12;

    // A single table keeps each description with its own amounts, even across pages.
    // Notes and long categories are wrapped rather than discarded or clipped.
    const columns = [124, 161, right];
    const descriptionWidth = 76;
    const tableHeader = () => {
      doc.setFillColor(236, 239, 244);
      doc.rect(left, y - 4, right - left, 9, 'F');
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(...navy);
      doc.setFontSize(9);
      doc.text('Item / category / notes', left + 2, y + 1);
      ['Estimate', 'Actual', 'Paid'].forEach((label, index) => {
        doc.text(label, columns[index] - 2, y + 1, { align: 'right' });
      });
      doc.setFont('helvetica', 'normal');
      y += 10;
    };
    const newTablePage = () => {
      doc.addPage();
      y = 19;
      tableHeader();
    };
    const expenses = budgetData.expenses || [];
    if (expenses.length) {
      tableHeader();
    } else {
      doc.text('No budget items', left, y);
    }
    for (const expense of expenses) {
      const description = doc.splitTextToSize(expense.description || '', descriptionWidth);
      const details = doc.splitTextToSize(
        [expense.category, expense.status, expense.notes].filter(Boolean).join(' | '),
        descriptionWidth
      );
      const lines = [...description, ...details];
      if (!lines.length) {
        lines.push('');
      }
      const rowHeight = Math.max(lines.length, 1) * lineHeight + 6;
      if (y + rowHeight > bottom) {
        newTablePage();
      }

      // A note can contain hundreds of short lines. Continue it onto another page
      // rather than printing past the footer; do not repeat its monetary amounts.
      let offset = 0;
      while (offset < lines.length) {
        if (offset > 0) {
          newTablePage();
          doc.setFontSize(9);
          doc.text('Item continued', left + 2, y);
          y += lineHeight;
        }
        doc.setTextColor(...navy);
        doc.setFontSize(9);
        const capacity = Math.floor((bottom - y - 6) / lineHeight);
        const chunk = lines.slice(offset, offset + capacity);
        for (const [index, line] of chunk.entries()) {
          doc.text(line, left + 2, y + index * lineHeight);
        }
        if (offset === 0) {
          const amounts = [
            money(expense.estimated),
            expense.actual > 0 ? money(expense.actual) : '-',
            money(expense.paid),
          ];
          for (const [index, value] of amounts.entries()) {
            doc.text(value, columns[index] - 2, y, { align: 'right' });
          }
        }
        offset += chunk.length;
        y += chunk.length * lineHeight + 6;
        doc.setDrawColor(217, 223, 231);
        doc.line(left, y - 4, right, y - 4);
      }
    }

    const pageCount = doc.getNumberOfPages();
    for (let page = 1; page <= pageCount; page += 1) {
      doc.setPage(page);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8);
      doc.setTextColor(...navy);
      doc.text(`Page ${page} of ${pageCount}`, right, 287, { align: 'right' });
    }

    doc.save(filename);
  }

  // Export timeline to PDF
  async exportTimelineToPDF(events, filename = 'timeline.pdf') {
    await this.loadPDFLib();

    const { jsPDF } = window.jspdf;
    const doc = new jsPDF();

    // Title
    doc.setFontSize(20);
    doc.text('Event Timeline', 20, 20);

    // Date
    doc.setFontSize(10);
    doc.text(`Generated: ${new Date().toLocaleDateString()}`, 20, 30);

    // Events
    let y = 45;
    doc.setFontSize(12);
    doc.text('Schedule', 20, y);

    y += 10;
    doc.setFontSize(9);

    // Sort events by time
    const sortedEvents = [...events].sort((a, b) => {
      const timeA = new Date(a.time || a.date).getTime();
      const timeB = new Date(b.time || b.date).getTime();
      return timeA - timeB;
    });

    sortedEvents.forEach(event => {
      if (y > 270) {
        doc.addPage();
        y = 20;
      }

      // Time
      const time = new Date(event.time).toLocaleTimeString('en-US', {
        hour: '2-digit',
        minute: '2-digit',
      });
      doc.setFont(undefined, 'bold');
      doc.text(time, 20, y);

      // Title
      doc.setFont(undefined, 'normal');
      doc.text(event.title, 50, y);

      y += 7;

      // Details
      if (event.description) {
        doc.setFontSize(8);
        const lines = doc.splitTextToSize(event.description, 170);
        doc.text(lines, 50, y);
        y += lines.length * 5;
      }

      if (event.supplier) {
        doc.setFontSize(8);
        doc.text(`Supplier: ${event.supplier}`, 50, y);
        y += 5;
      }

      if (event.duration) {
        doc.setFontSize(8);
        doc.text(`Duration: ${event.duration}`, 50, y);
        y += 5;
      }

      y += 5;
      doc.setFontSize(9);
    });

    // Save PDF
    doc.save(filename);
  }

  // Generate QR code for a URL
  async generateQRCode(url, containerId) {
    await this.loadQRCodeLib();

    const container =
      typeof containerId === 'string' ? document.getElementById(containerId) : containerId;

    if (!container) {
      throw new Error('Container not found');
    }

    // Clear existing QR code
    container.innerHTML = '';

    // Generate QR code
    new QRCode(container, {
      text: url,
      width: 256,
      height: 256,
      colorDark: '#0B8073',
      colorLight: '#ffffff',
      correctLevel: QRCode.CorrectLevel.H,
    });
  }

  // Helper: truncate text
  truncate(text, maxLength) {
    if (text.length <= maxLength) {
      return text;
    }
    return `${text.substring(0, maxLength - 3)}...`;
  }

  // Export guest list to CSV
  exportGuestListToCSV(guests, filename = 'guest-list.csv') {
    const guestData = guests.map(guest => ({
      Name: guest.name,
      Email: guest.email,
      Phone: guest.phone || '',
      'Plus One': guest.plusOne ? 'Yes' : 'No',
      RSVP: guest.rsvp || 'Pending',
      'Dietary Requirements': guest.dietary || '',
      Table: guest.table || '',
      Notes: guest.notes || '',
    }));

    this.exportToCSV(guestData, filename);
  }

  // Export supplier comparison to PDF
  async exportComparisonToPDF(suppliers, filename = 'supplier-comparison.pdf') {
    await this.loadPDFLib();

    const { jsPDF } = window.jspdf;
    const doc = new jsPDF();

    // Title
    doc.setFontSize(20);
    doc.text('Supplier Comparison', 20, 20);

    // Date
    doc.setFontSize(10);
    doc.text(`Generated: ${new Date().toLocaleDateString()}`, 20, 30);

    // Suppliers
    let y = 45;

    suppliers.forEach((supplier, index) => {
      if (y > 250) {
        doc.addPage();
        y = 20;
      }

      doc.setFontSize(14);
      doc.text(`${index + 1}. ${supplier.name}`, 20, y);

      y += 8;
      doc.setFontSize(10);

      doc.text(`Category: ${supplier.category || 'N/A'}`, 25, y);
      y += 6;
      doc.text(`Location: ${supplier.location || 'N/A'}`, 25, y);
      y += 6;
      doc.text(
        `Starting Price: £${supplier.startingPrice?.toLocaleString() || 'Contact for quote'}`,
        25,
        y
      );
      y += 6;
      doc.text(
        `Rating: ${supplier.rating?.toFixed(1) || 'N/A'} (${supplier.reviewCount || 0} reviews)`,
        25,
        y
      );
      y += 6;
      doc.text(
        `Capacity: ${supplier.minGuests || 0} - ${supplier.maxGuests || 'Unlimited'} guests`,
        25,
        y
      );
      y += 6;

      if (supplier.amenities && supplier.amenities.length > 0) {
        doc.text(`Amenities: ${supplier.amenities.slice(0, 5).join(', ')}`, 25, y);
        y += 6;
      }

      y += 8;
    });

    // Save PDF
    doc.save(filename);
  }
}

// Export singleton instance
// eslint-disable-next-line no-unused-vars
const exportUtility = new ExportUtility();

// Export for use in modules
if (typeof module !== 'undefined' && module.exports) {
  module.exports = ExportUtility;
}
