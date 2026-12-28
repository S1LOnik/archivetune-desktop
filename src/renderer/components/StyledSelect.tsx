import React, { forwardRef } from 'react';
import { ChevronDown } from 'lucide-react';

export interface StyledSelectProps extends React.SelectHTMLAttributes<HTMLSelectElement> {
  wrapperClassName?: string;
  chevronClassName?: string;
  chevronSize?: number;
}

const StyledSelect = forwardRef<HTMLSelectElement, StyledSelectProps>(function StyledSelect(
  {
    className = '',
    wrapperClassName,
    chevronClassName = '',
    chevronSize = 14,
    disabled,
    children,
    ...rest
  },
  ref,
) {
  const hasPr = /\bpr-(?:\d|\[)/.test(className);
  const hasWidth = /\bw-full\b/.test(className);
  const hasRight = /\bright-(?:\d|\[)/.test(chevronClassName);
  const hasColor = /\btext-/.test(chevronClassName);

  const wrapperCls = wrapperClassName ?? (hasWidth ? 'block w-full' : 'inline-flex');
  const selectCls = `appearance-none ${hasPr ? '' : 'pr-9'} ${className}`.trim();
  const iconCls = [
    'pointer-events-none absolute top-1/2 -translate-y-1/2',
    hasRight ? '' : 'right-2.5',
    hasColor ? '' : 'text-on-surface-variant',
    disabled ? 'opacity-40' : '',
    chevronClassName,
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <span className={`relative ${wrapperCls}`}>
      <select ref={ref} disabled={disabled} className={selectCls} {...rest}>
        {children}
      </select>
      <ChevronDown size={chevronSize} aria-hidden="true" className={iconCls} />
    </span>
  );
});

export default StyledSelect;
