'use strict';

(function () {
  if (!window.AdminShared) {
    return;
  }

  function installApprovalCopyFix() {
    if (AdminShared.__supplierApprovalCopyFixed) {
      return;
    }
    const originalShowConfirmModal = AdminShared.showConfirmModal;
    if (typeof originalShowConfirmModal !== 'function') {
      return;
    }

    // Preserve the original approval action (including its in-place table refresh)
    // and only correct the outdated permission promise at the modal boundary.
    AdminShared.showConfirmModal = function showConfirmModalWithSupplierPermissionCopy(
      options = {}
    ) {
      const next = { ...options };
      if (
        next.title === 'Approve Supplier' &&
        /publish calendar events/i.test(String(next.message || ''))
      ) {
        next.message =
          'Approve this supplier? They will be able to create packages, send messages and appear in search. Public calendar publishing still depends on the supplier category or an explicit admin override.';
      }
      return originalShowConfirmModal.call(AdminShared, next);
    };
    AdminShared.__supplierApprovalCopyFixed = true;
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', installApprovalCopyFix, { once: true });
  } else {
    installApprovalCopyFix();
  }
})();
