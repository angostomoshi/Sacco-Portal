import React from 'react';
import { FaBars, FaTimes } from 'react-icons/fa';

export default function SidebarToggle({ open, controls, onClick, className = '' }) {
  const label = open ? 'Close navigation' : 'Open navigation';
  return (
    <button
      type="button"
      className={`sacco-sidebar-toggle ${className}`}
      aria-controls={controls}
      aria-expanded={open}
      aria-label={label}
      title={label}
      onClick={onClick}
    >
      {open ? <FaTimes aria-hidden="true" /> : <FaBars aria-hidden="true" />}
    </button>
  );
}
