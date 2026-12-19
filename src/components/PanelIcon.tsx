import React from 'react';
import {
  Cpu,
  FolderTree,
  GraduationCap,
  ListTree,
  MessageSquare,
  MessagesSquare,
  Mic,
  Network,
  Shield,
  Terminal,
  Wrench,
} from 'lucide-react';
import type { PanelId } from '../../shared/types';

export const PanelIcon: React.FC<{ panelId: PanelId; className?: string }> = ({
  panelId,
  className = 'w-3.5 h-3.5 text-zinc-400',
}) => {
  switch (panelId) {
    case 'chat':
      return <MessageSquare className={className} />;
    case 'models':
      return <Cpu className={className} />;
    case 'shell':
      return <Terminal className={className} />;
    case 'tools':
      return <Wrench className={className} />;
    case 'files':
      return <FolderTree className={className} />;
    case 'graphify':
      return <Network className={className} />;
    case 'permissions':
      return <Shield className={className} />;
    case 'voice':
      return <Mic className={className} />;
    case 'training':
      return <GraduationCap className={className} />;
    case 'sessions':
      return <ListTree className={className} />;
    case 'boards':
      return <MessagesSquare className={className} />;
  }
};
