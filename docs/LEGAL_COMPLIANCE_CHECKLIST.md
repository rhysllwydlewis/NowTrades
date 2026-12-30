# Legal Compliance Checklist

## Overview

This document provides a comprehensive checklist for maintaining legal compliance for the EventFlow platform. Regular reviews ensure the platform continues to meet UK and international legal requirements.

## Quarterly Compliance Review

### Q1 (January-March) - Annual Legal Review

- [ ] Review all legal documents (Terms, Privacy, Legal Hub) for accuracy
- [ ] Update legal document effective dates if changes made
- [ ] Verify copyright year auto-updates ({{CURRENT_YEAR}} placeholder)
- [ ] Check company information is current and accurate
- [ ] Review Consumer Rights Act 2015 compliance
- [ ] Verify GDPR/UK GDPR compliance measures
- [ ] Update international data transfer details if processors change
- [ ] Review marketplace policies for regulatory changes

### Q2 (April-June) - Privacy & Data Protection Review

- [ ] Review data processing agreements with third parties
- [ ] Verify Standard Contractual Clauses are current
- [ ] Check data retention policies and schedule
- [ ] Review and update privacy notice if new features added
- [ ] Audit data security measures
- [ ] Review data breach response procedures
- [ ] Verify GDPR rights request handling process
- [ ] Check ICO registration is current

### Q3 (July-September) - Marketplace & Consumer Rights Review

- [ ] Review marketplace terms and policies
- [ ] Check supplier verification process effectiveness
- [ ] Review dispute resolution procedures
- [ ] Verify Consumer Rights Act compliance
- [ ] Check illegal content reporting mechanism functioning
- [ ] Review age verification enforcement
- [ ] Audit user complaints and resolutions
- [ ] Update FAQ and help documentation

### Q4 (October-December) - Year-End Preparation

- [ ] Prepare for year-end legal document updates
- [ ] Review Digital Services Act (DSA) compliance
- [ ] Check Online Safety Act compliance
- [ ] Verify payment security measures (PCI DSS)
- [ ] Review supplier and marketplace activity for policy violations
- [ ] Prepare annual compliance report
- [ ] Plan legal document updates for new year
- [ ] Schedule year-end legal consultation

## Operator details before commercial launch

- Preview: VEXI is the sole-trader trading name. Publish no proprietor address or invented company details.
- Keep the commercial launch blocked until the proprietor confirms the legal name and an appropriate, non-home geographical business address and monitored business email for public disclosure.
- After a review independent of configuration entry, set only the dedicated `PUBLIC_OPERATOR_*` values listed in `.env.example`. Use `sole-trader` for the type. Set `PUBLIC_OPERATOR_DETAILS_APPROVED=true` **only after explicit approval to publish the exact details**. The flag records a deployment decision; it does not verify identity or the legal sufficiency of an address.
- Open the rendered `/legal#company-info` as a signed-out visitor and follow the operator details links from Terms and Privacy. Check the details against the approved record before taking commercial traffic. The raw static file and isolated previews show no address, even if a preview environment incorrectly contains these variables.
- Never substitute a home address, arbitrary PO box, invented address, private account details, or test fixtures. Old business-address and registered-office variables are not publication sources.
- Revisit the disclosures, data-controller details, VAT status, invoices and receipts if the operator incorporates or its circumstances change. This release does not support a company operator.

## UK Legal Requirements Checklist

### Consumer Rights Act 2015

- [ ] Clear returns policy for trader sales (14-day cooling off)
- [ ] Distinction between trader and private sales explained
- [ ] Consumer rights information prominently displayed
- [ ] Contact information for returns and complaints
- [ ] Citizens Advice contact details provided
- [ ] Refund and return process clearly documented

### GDPR / UK GDPR

- [ ] Privacy notice published and accessible
- [ ] Legal basis for processing documented
- [ ] Data retention schedules defined
- [ ] GDPR rights request process operational
- [ ] Data Protection Officer contact provided ({{ADMIN_EMAIL}})
- [ ] Cookie consent mechanism functional
- [ ] International data transfer safeguards documented
- [ ] Data breach notification procedures in place
- [ ] ICO registration current

### Digital Services Act (DSA)

- [ ] Platform designated as information society service provider
- [ ] Illegal content reporting mechanism operational
- [ ] Response times for illegal content (24-48 hours)
- [ ] Transparency in content moderation decisions
- [ ] Terms of service clearly accessible
- [ ] Complaint and appeal mechanism available
- [ ] Records of moderation actions maintained

### Online Safety Act

- [ ] Age verification measures implemented (18+)
- [ ] Illegal content reporting and removal process
- [ ] Measures to prevent children's access
- [ ] Harmful content moderation
- [ ] User safety features and reporting tools
- [ ] Transparency reports (as applicable)

### Trading Standards

- [ ] Business information clearly displayed
- [ ] Contact details readily accessible
- [ ] No misleading advertising or claims
- [ ] Fair trading practices
- [ ] Prohibited items list maintained and enforced
- [ ] Counterfeit goods reporting mechanism

### Companies Act 2006

- [ ] Company name displayed on website
- [ ] Company registration number (when registered)
- [ ] Registered office address (when registered)
- [ ] Place of registration stated
- [ ] VAT number (if applicable)

## Marketplace Compliance Checklist

### Seller Requirements

- [ ] Clear listing guidelines published
- [ ] Prohibited items list maintained
- [ ] Seller verification process documented
- [ ] What we DO and DON'T verify clearly stated
- [ ] Seller responsibilities outlined
- [ ] Consequences for violations specified

### Buyer Protection

- [ ] Consumer rights information provided
- [ ] Secure payment method recommendations
- [ ] Dispute resolution process documented
- [ ] Scam prevention guidance
- [ ] Reporting mechanisms accessible
- [ ] Contact for support available

### Content Moderation

- [ ] Illegal content reporting functional
- [ ] Response time targets met (24-48 hours)
- [ ] Moderation decisions documented
- [ ] Appeal process available
- [ ] User notifications for removals
- [ ] Serious violations reported to authorities

## Supplier Platform Compliance

### Supplier Verification

- [ ] Verification process documented
- [ ] Limitations clearly stated
- [ ] User due diligence guidance provided
- [ ] Professional license requirements communicated
- [ ] Insurance recommendations provided
- [ ] Enhanced verification planned/implemented

### Service Contracts

- [ ] Platform role as intermediary clear
- [ ] Contract formation between user and supplier explained
- [ ] EventFlow not party to contracts stated
- [ ] Dispute resolution process available
- [ ] Payment arrangements documented

## Payment Processing Compliance

### Subscription Payments

- [ ] PCI DSS compliance via Stripe
- [ ] No card details stored on EventFlow servers
- [ ] Payment data encryption (TLS 1.3)
- [ ] 3D Secure / SCA implemented for EU/UK
- [ ] Refund process documented
- [ ] Billing inquiries contact provided

### Marketplace Payments

- [ ] Peer-to-peer payment model explained
- [ ] EventFlow's non-involvement stated
- [ ] Secure payment method guidance
- [ ] Buyer protection recommendations
- [ ] Scam prevention warnings
- [ ] Future payment processing plans disclosed

## Contact & Communication Compliance

### Required Contact Information

- [ ] General support email: {{SUPPORT_EMAIL}}
- [ ] Data protection inquiries: {{ADMIN_EMAIL}}
- [ ] Abuse reporting: {{ABUSE_EMAIL}}
- [ ] Privacy inquiries: {{PRIVACY_EMAIL}}
- [ ] Contact form functional
- [ ] Physical address (when available)
- [ ] ICO contact details provided

### Response Times

- [ ] Support inquiries: 48 hours
- [ ] Abuse reports: 24 hours acknowledgment
- [ ] Data rights requests: 30 days
- [ ] Illegal content reports: 24-48 hours
- [ ] Dispute mediation: 7-14 days
- [ ] Security issues: 48 hours

## Documentation Maintenance

### Legal Documents

- [ ] Terms of Use current and accessible
- [ ] Privacy Notice current and accessible
- [ ] Cookie Policy current and accessible
- [ ] Legal Hub comprehensive and up-to-date
- [ ] Marketplace Guide current
- [ ] All documents mobile-responsive
- [ ] All documents meet WCAG 2.1 AA standards

### Placeholder Management

- [ ] All placeholders defined in content-config.js
- [ ] Placeholders rendering correctly
- [ ] CONTENT_UPDATE_GUIDE.md up to date
- [ ] Date placeholders auto-updating
- [ ] Contact email placeholders correct
- [ ] Company information placeholders ready for updates

### Version Control

- [ ] Legal documents versioned
- [ ] Effective dates clearly stated
- [ ] Last updated dates displayed
- [ ] Change history maintained (internally)
- [ ] Major changes communicated to users

## Risk Assessment & Mitigation

### High Priority Risks

- [ ] Underage users - Age verification enforced
- [ ] Counterfeit goods - Reporting and removal process
- [ ] Payment fraud - Guidance and reporting
- [ ] Data breaches - Security measures and response plan
- [ ] Illegal content - Reporting and swift action
- [ ] Consumer rights violations - Clear policies and mediation

### Medium Priority Risks

- [ ] Supplier negligence - Disclaimer and due diligence guidance
- [ ] Marketplace disputes - Clear dispute resolution process
- [ ] Service quality complaints - Review system and reporting
- [ ] Privacy violations - GDPR compliance and monitoring
- [ ] Intellectual property infringement - DMCA process

### Low Priority Risks

- [ ] Website downtime - Uptime monitoring and backups
- [ ] Content moderation delays - Resource allocation
- [ ] User confusion - Clear documentation and support

## Incident Response

### Data Breach

- [ ] Immediate containment procedures
- [ ] ICO notification within 72 hours (if required)
- [ ] User notification without undue delay
- [ ] Incident documentation
- [ ] Post-incident review and improvements

### Illegal Content Discovery

- [ ] Immediate content review
- [ ] Removal if clearly illegal
- [ ] Law enforcement notification (if required)
- [ ] User account suspension/ban
- [ ] Documentation of actions taken

### Serious User Complaint

- [ ] Acknowledge within 24 hours
- [ ] Investigation within 7 days
- [ ] Resolution or explanation within 14 days
- [ ] Escalation path if unresolved
- [ ] Learn from complaint for improvements

## Annual Legal Consultation

Schedule annual review with legal counsel:

- [ ] Review all legal documents
- [ ] Check regulatory compliance
- [ ] Assess new legal developments
- [ ] Update policies as needed
- [ ] Document recommendations
- [ ] Implement approved changes

## Regulatory Monitoring

Stay informed of legal changes:

- [ ] Subscribe to ICO updates
- [ ] Monitor DSA implementation guidance
- [ ] Track Consumer Rights Act updates
- [ ] Follow Online Safety Act guidance
- [ ] Review trading standards guidance
- [ ] Monitor industry best practices

## Training & Awareness

Team training requirements:

- [ ] Admin team trained on GDPR compliance
- [ ] Support team trained on consumer rights
- [ ] Moderation team trained on illegal content
- [ ] All team trained on privacy requirements
- [ ] Regular refresher training scheduled
- [ ] New team members onboarded on compliance

## Reporting & Documentation

Maintain compliance records:

- [ ] Quarterly compliance review reports
- [ ] Data rights request log
- [ ] Content moderation decisions log
- [ ] Security incident log
- [ ] User complaint and resolution log
- [ ] Policy update history
- [ ] Training completion records

## Contact for Legal Compliance

- **Internal Legal Contact:** [To be assigned]
- **External Legal Counsel:** [To be assigned]
- **Data Protection Officer:** {{ADMIN_EMAIL}}
- **Compliance Manager:** [To be assigned]

## Version History

- **v1.0.0** (January 2026) - Initial compliance checklist created
- Future updates will be documented here

## Notes

This checklist should be reviewed and updated:

- When new regulations are introduced
- When new features are added to the platform
- Following significant compliance incidents
- At least annually as part of legal review

**Remember:** Legal compliance is ongoing, not a one-time task. Regular reviews and updates are essential to maintain compliance and protect the business and users.
