// Initialize core utilities
document.addEventListener('DOMContentLoaded', () => {
  // Initialize error boundary
  window.errorBoundary = new ErrorBoundary({
    showErrorDetails: window.location.hostname === 'localhost',
  });

  // Update SEO for marketplace page
  if (window.seoHelper) {
    window.seoHelper.setAll({
      title: 'Trade Marketplace — Buy & Sell Tools and Materials',
      description:
        'Buy and sell used tools and surplus materials. UK-focused marketplace with no platform fees. Physical items only — arrange payments directly.',
      keywords: [
        'trade marketplace',
        'used tools',
        'building materials',
        'DIY supplies',
        'UK marketplace',
      ],
      canonical: '/marketplace',
      type: 'website',
    });
  }
});
