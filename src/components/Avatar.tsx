import { avatarTone, cx, initials } from '../lib/utils';

interface AvatarProps {
  name: string;
  email?: string;
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}

export function Avatar({ name, email = '', size = 'md', className }: AvatarProps) {
  const seed = email || name;
  return (
    <span
      className={cx('avatar', `avatar-${size}`, `tone-${avatarTone(seed)}`, className)}
      aria-hidden="true"
    >
      {initials(name, email)}
    </span>
  );
}
