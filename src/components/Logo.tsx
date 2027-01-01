import logo from '../assets/logo.svg';
import { cx } from '../lib/utils';

interface LogoProps {
  size?: number;
  className?: string;
}

export function LogoMark({ size = 38, className }: LogoProps) {
  return (
    <img src={logo} width={size} height={size} className={cx('logo-mark', className)} alt="" />
  );
}
